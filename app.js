'use strict';

/* =========================================================
   CONFIGURATION
========================================================= */

const CONFIG = {
  humanVersion: '3.3.6',
  genderScoreMinimum: 0.60,
  detectionIntervalMs: 850,

  faceEffect: {
    enabled: true,
    revealDelayMs: 4500,
    trackingIntervalMs: 10,
    renderFps: 60,
    renderScale: 1.0,
    maxPixelRatio: 1.5,
    faceStrength: 0.30,
    noseStrength: 0.3,
    mouthStrength: 0.41,
    keepDistortionDuringNameReveal: true,
  },
};

const AGE_BRACKET_LABELS = {
  under_40: 'Under 40',
  over_40: 'Over 40',
  exactly_40: 'Exactly 40',
};

const ASSIGNED_NAMES = {
  woman_under_40: 'giada',
  woman_over_40: 'Pazia',
  man_over_40: 'graziano',
  man_under_40: 'guido',
};

const DEFAULT_FACE_BOX = [0.25, 0.15, 0.5, 0.7];

const HUMAN_CONFIG = {
  modelBasePath: `https://cdn.jsdelivr.net/npm/@vladmandic/human@${CONFIG.humanVersion}/models/`,
  face: {
    enabled: true,
    detector: {
      enabled: true,
      maxDetected: 2,
    },
    mesh: {
      enabled: true,
    },
    description: {
      enabled: true,
    },
    iris: {
      enabled: false,
    },
    emotion: {
      enabled: false,
    },
  },
  body: { enabled: false },
  hand: { enabled: false },
  object: { enabled: false },
  gesture: { enabled: false },
  segmentation: { enabled: false },
};

/* =========================================================
   DOM ELEMENTS
========================================================= */

const screens = {
  welcome: document.getElementById('welcome-screen'),
  camera: document.getElementById('camera-screen'),
  slideshow: document.getElementById('slideshow-screen'),
};

const elements = {
  video: document.getElementById('camera'),
  cameraFrame: document.getElementById('camera-frame'),
  cameraPlaceholderTitle: document.getElementById('camera-placeholder-title'),
  status: document.getElementById('status'),
  startButton: document.getElementById('start-button'),
  stopButton: document.getElementById('stop-button'),
  nameReveal: document.getElementById('name-reveal'),
  revealName: document.getElementById('reveal-name'),
};

const {
  video,
  cameraFrame,
  cameraPlaceholderTitle,
  status,
  startButton,
  stopButton,
  nameReveal,
  revealName,
} = elements;

/* =========================================================
   APPLICATION STATE
========================================================= */

const state = {
  human: null,
  humanPromise: null,

  stream: null,
  cameraSession: 0,

  detectionRunning: false,
  detectionTimer: null,

  distortionRenderer: null,
  distortionRevealTimer: null,
  distortionTrackingTimer: null,
  distortionRunId: 0,
  distortionTracking: false,
};

/* =========================================================
   SCREEN AND UI HELPERS
========================================================= */

function showScreen(name) {
  Object.entries(screens).forEach(([screenName, element]) => {
    element.classList.toggle('hidden', screenName !== name);
  });
}

// Used by the slideshow controller.
window.showChristmasScreen = showScreen;

function setStatus(message) {
  status.textContent = message;
}

function showCameraPlaceholder(title) {
  cameraPlaceholderTitle.textContent = title;
  cameraFrame.classList.remove('active');
}

function setBackButton() {
  stopButton.textContent = 'Back to welcome';
  stopButton.dataset.mode = 'back';
}

function clearNameReveal() {
  nameReveal.classList.add('hidden');
  nameReveal.classList.remove('is-visible', 'is-fallback');
  revealName.textContent = '';
}

/* =========================================================
   DEMOGRAPHIC DETECTION
========================================================= */

function getGenderLabel(face) {
  const score = Number(face.genderScore) || 0;

  if (score < CONFIG.genderScoreMinimum) {
    return null;
  }

  const gender = String(face.gender || '').toLowerCase();

  if (gender === 'male') return 'man';
  if (gender === 'female') return 'woman';

  return null;
}

function makeDemographicResult(face) {
  if (!Number.isFinite(face.age)) {
    return null;
  }

  const gender = getGenderLabel(face);

  if (!gender) {
    return null;
  }

  let ageBracket;

  if (face.age < 40) {
    ageBracket = 'under_40';
  } else if (face.age > 40) {
    ageBracket = 'over_40';
  } else {
    ageBracket = 'exactly_40';
  }

  const segmentKey = `${gender}_${ageBracket}`;
  const matched = Object.prototype.hasOwnProperty.call(
    ASSIGNED_NAMES,
    segmentKey,
  );

  return {
    gender,
    age: face.age,
    ageBracket,
    ageBracketLabel: AGE_BRACKET_LABELS[ageBracket],
    segmentKey,
    displayName: ASSIGNED_NAMES[segmentKey]
      || 'mmm.. you are not supposed to be here..',
    matched,
  };
}

/* =========================================================
   HUMAN.JS INITIALISATION
========================================================= */

async function getHuman() {
  if (state.human) {
    return state.human;
  }

  // Reuse an existing load operation if another camera session
  // requests Human.js while the models are still loading.
  if (!state.humanPromise) {
    if (!window.Human?.Human) {
      throw new Error(
        'The detection model did not load. Check your internet connection and try again.',
      );
    }

    const instance = new window.Human.Human(HUMAN_CONFIG);

    state.humanPromise = (async () => {
      await instance.load();
      await instance.warmup();

      state.human = instance;

      return instance;
    })().catch((error) => {
      state.humanPromise = null;
      throw error;
    });
  }

  return state.humanPromise;
}

/* =========================================================
   CAMERA AND DETECTION CLEANUP
========================================================= */

function stopDetectionLoop() {
  state.detectionRunning = false;

  if (state.detectionTimer !== null) {
    window.clearTimeout(state.detectionTimer);
    state.detectionTimer = null;
  }
}

function stopStream(mediaStream) {
  mediaStream?.getTracks().forEach((track) => track.stop());
}

function stopCameraTracks() {
  // Invalidates any pending camera startup or detection request.
  state.cameraSession += 1;

  stopDetectionLoop();
  stopFaceDistortion();

  stopStream(state.stream);
  state.stream = null;

  video.pause();
  video.srcObject = null;

  cameraFrame.classList.remove('active');
}

function showCameraError(error, defaultMessage) {
  console.error('Camera error:', error);

  stopCameraTracks();
  showCameraPlaceholder('Camera unavailable');

  setStatus(error.message || defaultMessage);
  setBackButton();
}

/* =========================================================
   FACE MESH COORDINATES
========================================================= */

function getValidMeshPoint(mesh, index) {
  const point = mesh?.[index];

  if (!point || point.length < 2) {
    return null;
  }

  const x = Number(point[0]);
  const y = Number(point[1]);

  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return null;
  }

  return [
    Math.min(1, Math.max(0, x)),
    Math.min(1, Math.max(0, y)),
  ];
}

function getFaceEffectCoordinates(face) {
  const box = Array.isArray(face?.boxRaw)
    ? face.boxRaw
    : DEFAULT_FACE_BOX;

  const boxX = Number.isFinite(box[0]) ? box[0] : DEFAULT_FACE_BOX[0];
  const boxY = Number.isFinite(box[1]) ? box[1] : DEFAULT_FACE_BOX[1];
  const boxWidth = Number.isFinite(box[2]) ? box[2] : DEFAULT_FACE_BOX[2];
  const boxHeight = Number.isFinite(box[3]) ? box[3] : DEFAULT_FACE_BOX[3];

  const mesh = face?.meshRaw;

  const nose = getValidMeshPoint(mesh, 1)
    || [boxX + boxWidth * 0.5, boxY + boxHeight * 0.57];

  const upperLip = getValidMeshPoint(mesh, 13);
  const lowerLip = getValidMeshPoint(mesh, 14);

  const mouth = upperLip && lowerLip
    ? [
        (upperLip[0] + lowerLip[0]) * 0.5,
        (upperLip[1] + lowerLip[1]) * 0.5,
      ]
    : [boxX + boxWidth * 0.5, boxY + boxHeight * 0.75];

  const faceCentre = [
    boxX + boxWidth * 0.5,
    boxY + boxHeight * 0.52,
  ];

  // Convert Human.js top-left coordinates to WebGL bottom-left coordinates.
  return {
    face: [faceCentre[0], 1 - faceCentre[1]],
    faceRadius: [
      Math.max(0.06, boxWidth * 0.66),
      Math.max(0.07, boxHeight * 0.66),
    ],
    nose: [nose[0], 1 - nose[1]],
    mouth: [mouth[0], 1 - mouth[1]],
    noseRadius: [
      Math.max(0.04, boxWidth * 0.25),
      Math.max(0.04, boxHeight * 0.22),
    ],
    mouthRadius: [
      Math.max(0.05, boxWidth * 0.36),
      Math.max(0.03, boxHeight * 0.14),
    ],
  };
}

/* =========================================================
   FACE DISTORTION SHADERS
========================================================= */

const VERTEX_SHADER_SOURCE = `
  attribute vec2 a_position;
  varying vec2 v_uv;

  void main() {
    v_uv = (a_position + 1.0) * 0.5;
    gl_Position = vec4(a_position, 0.0, 1.0);
  }
`;

const FRAGMENT_SHADER_SOURCE = `
  precision mediump float;

  varying vec2 v_uv;

  uniform sampler2D u_video;
  uniform vec2 u_coverScale;

  uniform vec2 u_face;
  uniform vec2 u_faceRadius;

  uniform vec2 u_nose;
  uniform vec2 u_noseRadius;

  uniform vec2 u_mouth;
  uniform vec2 u_mouthRadius;

  uniform float u_faceStrength;
  uniform float u_noseStrength;
  uniform float u_mouthStrength;

  void main() {
    // Match object-fit: cover so the canvas crop matches the video.
    vec2 uv = (v_uv - vec2(0.5)) * u_coverScale + vec2(0.5);

    // Distort the overall face.
    vec2 faceDelta = uv - u_face;
    float faceDistance = length(faceDelta / max(u_faceRadius, vec2(0.001)));
    float faceFalloff = 1.0 - smoothstep(0.35, 1.05, faceDistance);

    uv = u_face + faceDelta * (1.0 - u_faceStrength * faceFalloff);

    // Enlarge the nose.
    vec2 noseDelta = uv - u_nose;
    float noseDistance = length(noseDelta / max(u_noseRadius, vec2(0.001)));
    float noseFalloff = 1.0 - smoothstep(0.45, 1.0, noseDistance);

    uv = u_nose + noseDelta * (1.0 - u_noseStrength * noseFalloff);

    // Widen the mouth horizontally.
    vec2 mouthDelta = uv - u_mouth;
    float mouthDistance = length(mouthDelta / max(u_mouthRadius, vec2(0.001)));
    float mouthFalloff = 1.0 - smoothstep(0.35, 1.0, mouthDistance);

    uv.x = u_mouth.x
      + mouthDelta.x * (1.0 - u_mouthStrength * mouthFalloff);

    gl_FragColor = texture2D(u_video, clamp(uv, 0.0, 1.0));
  }
`;

/* =========================================================
   FACE DISTORTION RENDERER
========================================================= */

function createFaceDistortionRenderer() {
  const canvas = document.createElement('canvas');

  canvas.className = 'face-distortion-canvas';
  canvas.setAttribute('aria-hidden', 'true');

  const frameCorners = Array.from(
    cameraFrame.querySelectorAll('.frame-corner'),
  );

  const originalStyles = {
    framePosition: cameraFrame.style.position,
    videoPosition: video.style.position,
    videoZIndex: video.style.zIndex,
    nameRevealZIndex: nameReveal.style.zIndex,
    cornerZIndexes: frameCorners.map((corner) => corner.style.zIndex),
  };

  if (window.getComputedStyle(cameraFrame).position === 'static') {
    cameraFrame.style.position = 'relative';
  }

  // Match the existing mirrored selfie video.
  const videoTransform = window.getComputedStyle(video).transform;

  if (videoTransform && videoTransform !== 'none') {
    canvas.style.transform = videoTransform;
  }

  const gl = canvas.getContext('webgl', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
  }) || canvas.getContext('experimental-webgl');

  if (!gl) {
    cameraFrame.style.position = originalStyles.framePosition;

    throw new Error(
      'This browser does not support the graphics needed for the face effect.',
    );
  }

  function compileShader(type, source) {
    const shader = gl.createShader(type);

    if (!shader) {
      throw new Error('Could not create the face-effect shader.');
    }

    gl.shaderSource(shader, source);
    gl.compileShader(shader);

    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const message = gl.getShaderInfoLog(shader) || 'Unknown shader error';

      gl.deleteShader(shader);

      throw new Error(`Could not initialise the face effect: ${message}`);
    }

    return shader;
  }

  const vertexShader = compileShader(
    gl.VERTEX_SHADER,
    VERTEX_SHADER_SOURCE,
  );

  const fragmentShader = compileShader(
    gl.FRAGMENT_SHADER,
    FRAGMENT_SHADER_SOURCE,
  );

  const program = gl.createProgram();

  if (!program) {
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);

    throw new Error('Could not create the face-effect programme.');
  }

  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);

  gl.deleteShader(vertexShader);
  gl.deleteShader(fragmentShader);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const message = gl.getProgramInfoLog(program) || 'Unknown programme error';

    gl.deleteProgram(program);

    throw new Error(`Could not initialise the face effect: ${message}`);
  }

  const buffer = gl.createBuffer();
  const texture = gl.createTexture();

  if (!buffer || !texture) {
    gl.deleteBuffer(buffer);
    gl.deleteTexture(texture);
    gl.deleteProgram(program);

    throw new Error(
      'Could not allocate the face-effect graphics resources.',
    );
  }

  gl.useProgram(program);

  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([
      -1, -1,
       1, -1,
      -1,  1,
       1,  1,
    ]),
    gl.STATIC_DRAW,
  );

  const positionLocation = gl.getAttribLocation(program, 'a_position');

  gl.enableVertexAttribArray(positionLocation);
  gl.vertexAttribPointer(positionLocation, 2, gl.FLOAT, false, 0, 0);

  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);

  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);

  const uniforms = {
    video: gl.getUniformLocation(program, 'u_video'),
    coverScale: gl.getUniformLocation(program, 'u_coverScale'),

    face: gl.getUniformLocation(program, 'u_face'),
    faceRadius: gl.getUniformLocation(program, 'u_faceRadius'),

    nose: gl.getUniformLocation(program, 'u_nose'),
    noseRadius: gl.getUniformLocation(program, 'u_noseRadius'),

    mouth: gl.getUniformLocation(program, 'u_mouth'),
    mouthRadius: gl.getUniformLocation(program, 'u_mouthRadius'),

    faceStrength: gl.getUniformLocation(program, 'u_faceStrength'),
    noseStrength: gl.getUniformLocation(program, 'u_noseStrength'),
    mouthStrength: gl.getUniformLocation(program, 'u_mouthStrength'),
  };

  gl.uniform1i(uniforms.video, 0);

  gl.uniform1f(
    uniforms.faceStrength,
    CONFIG.faceEffect.faceStrength,
  );

  gl.uniform1f(
    uniforms.noseStrength,
    CONFIG.faceEffect.noseStrength,
  );

  gl.uniform1f(
    uniforms.mouthStrength,
    CONFIG.faceEffect.mouthStrength,
  );

  // Keep the canvas above the video and below the decorations.
  Object.assign(video.style, {
    position: 'relative',
    zIndex: '1',
  });

  Object.assign(canvas.style, {
    position: 'absolute',
    inset: '0',
    display: 'block',
    width: '100%',
    height: '100%',
    zIndex: '3',
    pointerEvents: 'none',
    borderRadius: window.getComputedStyle(video).borderRadius,
  });

  frameCorners.forEach((corner) => {
    corner.style.zIndex = '4';
  });

  nameReveal.style.zIndex = '5';

  cameraFrame.appendChild(canvas);

  let animationFrame = null;
  let active = false;
  let lastRenderTime = 0;
  let faceCoordinates = getFaceEffectCoordinates(null);

  function resizeCanvas() {
    const bounds = cameraFrame.getBoundingClientRect();

    if (!bounds.width || !bounds.height) {
      return false;
    }

    const pixelRatio = Math.min(
      window.devicePixelRatio || 1,
      CONFIG.faceEffect.maxPixelRatio,
    ) * CONFIG.faceEffect.renderScale;

    const width = Math.max(1, Math.round(bounds.width * pixelRatio));
    const height = Math.max(1, Math.round(bounds.height * pixelRatio));

    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;

      gl.viewport(0, 0, width, height);
    }

    const sourceWidth = video.videoWidth || 1;
    const sourceHeight = video.videoHeight || 1;

    const sourceAspect = sourceWidth / sourceHeight;
    const targetAspect = bounds.width / bounds.height;

    const coverScale = sourceAspect > targetAspect
      ? [targetAspect / sourceAspect, 1]
      : [1, sourceAspect / targetAspect];

    gl.uniform2f(
      uniforms.coverScale,
      coverScale[0],
      coverScale[1],
    );

    return true;
  }

  function render(timestamp) {
    if (!active) {
      return;
    }

    const frameInterval = 1000 / CONFIG.faceEffect.renderFps;
    const videoReady = video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;

    if (
      videoReady
      && timestamp - lastRenderTime >= frameInterval
      && resizeCanvas()
    ) {
      gl.useProgram(program);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);

      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        video,
      );

      gl.uniform2f(
        uniforms.face,
        faceCoordinates.face[0],
        faceCoordinates.face[1],
      );

      gl.uniform2f(
        uniforms.faceRadius,
        faceCoordinates.faceRadius[0],
        faceCoordinates.faceRadius[1],
      );

      gl.uniform2f(
        uniforms.nose,
        faceCoordinates.nose[0],
        faceCoordinates.nose[1],
      );

      gl.uniform2f(
        uniforms.noseRadius,
        faceCoordinates.noseRadius[0],
        faceCoordinates.noseRadius[1],
      );

      gl.uniform2f(
        uniforms.mouth,
        faceCoordinates.mouth[0],
        faceCoordinates.mouth[1],
      );

      gl.uniform2f(
        uniforms.mouthRadius,
        faceCoordinates.mouthRadius[0],
        faceCoordinates.mouthRadius[1],
      );

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      lastRenderTime = timestamp;
    }

    animationFrame = window.requestAnimationFrame(render);
  }

  return {
    setFace(face) {
      faceCoordinates = getFaceEffectCoordinates(face);
    },

    start() {
      if (active) {
        return;
      }

      active = true;
      canvas.style.display = 'block';

      animationFrame = window.requestAnimationFrame(render);
    },

    destroy() {
      active = false;

      if (animationFrame !== null) {
        window.cancelAnimationFrame(animationFrame);
      }

      gl.deleteTexture(texture);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);

      canvas.remove();

      // Restore the original inline styles.
      video.style.position = originalStyles.videoPosition;
      video.style.zIndex = originalStyles.videoZIndex;

      cameraFrame.style.position = originalStyles.framePosition;

      nameReveal.style.zIndex = originalStyles.nameRevealZIndex;

      frameCorners.forEach((corner, index) => {
        corner.style.zIndex = originalStyles.cornerZIndexes[index];
      });
    },
  };
}

/* =========================================================
   FACE DISTORTION CONTROL
========================================================= */

function stopFaceDistortion() {
  // Invalidates any tracking request already in progress.
  state.distortionRunId += 1;
  state.distortionTracking = false;

  if (state.distortionRevealTimer !== null) {
    window.clearTimeout(state.distortionRevealTimer);
    state.distortionRevealTimer = null;
  }

  if (state.distortionTrackingTimer !== null) {
    window.clearTimeout(state.distortionTrackingTimer);
    state.distortionTrackingTimer = null;
  }

  if (state.distortionRenderer) {
    state.distortionRenderer.destroy();
    state.distortionRenderer = null;
  }
}

function isDistortionActive(runId) {
  return (
    runId === state.distortionRunId
    && state.distortionTracking
  );
}

async function trackFaceDuringDistortion(runId) {
  if (!isDistortionActive(runId) || !state.stream) {
    return;
  }

  try {
    // Demographic estimation is no longer needed during the effect.
    const detection = await state.human.detect(video, {
      face: {
        description: {
          enabled: false,
        },
      },
    });

    if (!isDistortionActive(runId)) {
      return;
    }

    const faces = Array.isArray(detection.face)
      ? detection.face
      : [];

    if (faces.length === 1 && state.distortionRenderer) {
      state.distortionRenderer.setFace(faces[0]);
    }
  } catch (error) {
    // Keep the last valid mesh if a tracking frame fails.
    console.warn('Face-effect tracking frame failed:', error);
  }

  if (isDistortionActive(runId)) {
    state.distortionTrackingTimer = window.setTimeout(
      () => trackFaceDuringDistortion(runId),
      CONFIG.faceEffect.trackingIntervalMs,
    );
  }
}

/* =========================================================
   NAME REVEAL AND DETECTION COMPLETION
========================================================= */

function revealDetectedName(result) {
  revealName.textContent = result.displayName;

  nameReveal.classList.toggle('is-fallback', !result.matched);
  nameReveal.classList.remove('hidden');

  // Restart the reveal animation.
  void nameReveal.offsetWidth;

  nameReveal.classList.add('is-visible');

  setStatus('Detection complete. Your Christmas story is ready.');

  stopButton.textContent = 'Back to welcome';
  stopButton.dataset.mode = 'back';

  // Integration point for the questions and slideshow stage.
  window.demographicResult = result;

  window.dispatchEvent(
    new CustomEvent('demographic-detected', {
      detail: result,
    }),
  );
}

function completeDetection(result, face) {
  stopDetectionLoop();

  if (!CONFIG.faceEffect.enabled) {
    revealDetectedName(result);
    return;
  }

  stopFaceDistortion();

  try {
    state.distortionRenderer = createFaceDistortionRenderer();

    state.distortionRenderer.setFace(face);
    state.distortionRenderer.start();

    state.distortionTracking = true;

    const runId = state.distortionRunId;

    trackFaceDuringDistortion(runId);

    setStatus(
      'Face effect active. Look at the camera for a few seconds…',
    );

    state.distortionRevealTimer = window.setTimeout(() => {
      state.distortionRevealTimer = null;

      if (!CONFIG.faceEffect.keepDistortionDuringNameReveal) {
        stopFaceDistortion();
      }

      revealDetectedName(result);
    }, Math.max(0, CONFIG.faceEffect.revealDelayMs));
  } catch (error) {
    console.error('Could not start the face distortion effect:', error);

    stopFaceDistortion();

    setStatus(
      `Face effect unavailable: ${error.message || 'graphics initialisation failed'}`,
    );

    // The main experience continues even when WebGL is unavailable.
    state.distortionRevealTimer = window.setTimeout(() => {
      state.distortionRevealTimer = null;
      revealDetectedName(result);
    }, 1200);
  }
}

/* =========================================================
   FACE DETECTION LOOP
========================================================= */

async function checkFrame(sessionId) {
  if (
    sessionId !== state.cameraSession
    || !state.detectionRunning
  ) {
    return;
  }

  state.detectionTimer = null;

  try {
    const detection = await state.human.detect(video);

    // Ignore results from a camera session that has since been cancelled.
    if (
      sessionId !== state.cameraSession
      || !state.detectionRunning
    ) {
      return;
    }

    const faces = Array.isArray(detection.face)
      ? detection.face
      : [];

    if (faces.length === 0) {
      setStatus('No face in view yet. Look towards the camera.');
    } else if (faces.length > 1) {
      setStatus('Please make sure only one person is in the frame.');
    } else {
      const demographic = makeDemographicResult(faces[0]);

      if (demographic) {
        completeDetection(demographic, faces[0]);
        return;
      }

      setStatus('Face detected. Hold still for a moment…');
    }
  } catch (error) {
    // Do not let an old request affect a newer camera session.
    if (sessionId !== state.cameraSession) {
      return;
    }

    showCameraError(error, 'Detection failed. Please try again.');
    return;
  }

  if (
    sessionId === state.cameraSession
    && state.detectionRunning
  ) {
    state.detectionTimer = window.setTimeout(
      () => checkFrame(sessionId),
      CONFIG.detectionIntervalMs,
    );
  }
}

/* =========================================================
   CAMERA STARTUP
========================================================= */

async function startCamera() {
  // Clean up any previous session and create a new session identifier.
  stopCameraTracks();

  const sessionId = state.cameraSession;

  startButton.disabled = true;

  stopButton.disabled = false;
  stopButton.textContent = 'Cancel';

  delete stopButton.dataset.mode;

  showScreen('camera');
  clearNameReveal();

  showCameraPlaceholder('Starting camera…');
  setStatus('Requesting camera access…');

  window.demographicResult = null;

  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        'Camera access requires HTTPS or localhost in a supported browser.',
      );
    }

    const newStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: 'user' },
        width: { ideal: 720 },
        height: { ideal: 540 },
      },
    });

    // The user may have cancelled while the browser was requesting access.
    if (sessionId !== state.cameraSession) {
      stopStream(newStream);
      return;
    }

    state.stream = newStream;
    video.srcObject = state.stream;

    await video.play();

    if (sessionId !== state.cameraSession) {
      return;
    }

    cameraFrame.classList.add('active');

    setStatus('Loading the detection model…');

    await getHuman();

    if (sessionId !== state.cameraSession) {
      return;
    }

    state.detectionRunning = true;

    setStatus('Camera ready. Looking for one face…');

    checkFrame(sessionId);
  } catch (error) {
    if (sessionId !== state.cameraSession) {
      return;
    }

    showCameraError(error, 'Could not start the camera.');
  }
}

/* =========================================================
   RESET AND EVENT LISTENERS
========================================================= */

function resetForWelcome() {
  stopCameraTracks();

  startButton.disabled = false;

  stopButton.disabled = false;
  stopButton.textContent = 'Cancel';

  delete stopButton.dataset.mode;

  clearNameReveal();

  showCameraPlaceholder('Camera preview');
  showScreen('welcome');
}

startButton.addEventListener('click', startCamera);
stopButton.addEventListener('click', resetForWelcome);

window.addEventListener('christmas-slideshow-opened', stopCameraTracks);

document.addEventListener('visibilitychange', () => {
  if (document.hidden && state.stream) {
    stopCameraTracks();

    showCameraPlaceholder('Camera paused');
    setStatus('Camera stopped because the page is no longer visible.');

    setBackButton();
  }
});

window.addEventListener('pagehide', stopCameraTracks);
