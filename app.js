'use strict';

// Human.js performs face detection and age/gender estimation locally in this browser.
const HUMAN_VERSION = '3.3.6';
const GENDER_SCORE_MINIMUM = 0.60;
const CHECK_EVERY_MS = 850;

const screens = {
  welcome: document.getElementById('welcome-screen'),
  camera: document.getElementById('camera-screen'),
  slideshow: document.getElementById('slideshow-screen'),
};

// The slideshow controller uses this shared screen switcher.
window.showChristmasScreen = showScreen;

const video = document.getElementById('camera');
const cameraFrame = document.getElementById('camera-frame');
const cameraPlaceholderTitle = document.getElementById('camera-placeholder-title');
const statusText = document.getElementById('status');
const startButton = document.getElementById('start-button');
const stopButton = document.getElementById('stop-button');
const nameReveal = document.getElementById('name-reveal');
const revealName = document.getElementById('reveal-name');

let human;
let stream;
let running = false;
let checking = false;
let checkTimer;

const humanConfig = {
  modelBasePath: `https://cdn.jsdelivr.net/npm/@vladmandic/human@${HUMAN_VERSION}/models/`,
  face: {
    enabled: true,
    detector: { enabled: true, maxDetected: 2 },
    mesh: { enabled: false },
    description: { enabled: true },
    iris: { enabled: false },
    emotion: { enabled: false },
  },
  body: { enabled: false },
  hand: { enabled: false },
  object: { enabled: false },
  gesture: { enabled: false },
  segmentation: { enabled: false },
};

function showScreen(name) {
  Object.entries(screens).forEach(([screenName, element]) => {
    element.classList.toggle('hidden', screenName !== name);
  });
}

function setStatus(message) {
  statusText.textContent = message;
}

function showCameraPlaceholder(title) {
  cameraPlaceholderTitle.textContent = title;
  cameraFrame.classList.remove('active');
}

function getGenderLabel(face) {
  const score = Number(face.genderScore) || 0;
  if (score < GENDER_SCORE_MINIMUM) return null;

  const gender = String(face.gender || '').toLowerCase();
  if (gender === 'male') return 'man';
  if (gender === 'female') return 'woman';
  return null;
}

function makeDemographicResult(face) {
  if (!Number.isFinite(face.age)) return null;

  const gender = getGenderLabel(face);
  if (!gender) return null;

  const ageBracket = face.age < 40
    ? 'under_40'
    : face.age > 40
      ? 'over_40'
      : 'exactly_40';
  const segmentKey = `${gender}_${ageBracket}`;
  const assignedNames = {
    woman_under_40: 'giada',
    woman_over_40: 'Pazia',
    man_over_40: 'graziano',
    man_under_40: 'guido',
  };

  return {
    gender,
    age: face.age,
    ageBracket,
    ageBracketLabel: {
      under_40: 'Under 40',
      over_40: 'Over 40',
      exactly_40: 'Exactly 40',
    }[ageBracket],
    segmentKey,
    displayName: assignedNames[segmentKey] || 'mmm.. you are not supposed to be here..',
    matched: Object.prototype.hasOwnProperty.call(assignedNames, segmentKey),
  };
}

function stopDetectionLoop() {
  running = false;
  if (checkTimer) {
    window.clearTimeout(checkTimer);
    checkTimer = null;
  }
}

function stopCameraTracks() {
  stopDetectionLoop();
  if (stream) {
    stream.getTracks().forEach((track) => track.stop());
    stream = null;
  }
  video.pause();
  video.srcObject = null;
  cameraFrame.classList.remove('active');
}

function clearNameReveal() {
  nameReveal.classList.add('hidden');
  nameReveal.classList.remove('is-visible', 'is-fallback');
  revealName.textContent = '';
}

function resetForWelcome() {
  stopCameraTracks();
  checking = false;
  startButton.disabled = false;
  stopButton.disabled = false;
  stopButton.textContent = 'Cancel';
  delete stopButton.dataset.mode;
  clearNameReveal();
  showCameraPlaceholder('Camera preview');
  showScreen('welcome');
}

function completeDetection(result) {
  // Stop further analysis, but deliberately keep the camera stream running.
  stopDetectionLoop();
  revealName.textContent = result.displayName;
  nameReveal.classList.toggle('is-fallback', !result.matched);
  nameReveal.classList.remove('hidden');
  void nameReveal.offsetWidth;
  nameReveal.classList.add('is-visible');

  setStatus('Detection complete. Your Christmas story is ready.');
  stopButton.textContent = 'Back to welcome';
  stopButton.dataset.mode = 'back';

  // Integration point for the next stage (questions and Instagram-style slides).
  // Example: window.addEventListener('demographic-detected', event => { ... });
  window.demographicResult = result;
  window.dispatchEvent(new CustomEvent('demographic-detected', { detail: result }));
}

async function getHuman() {
  if (human) return human;
  if (!window.Human?.Human) {
    throw new Error('The detection model did not load. Check your internet connection and try again.');
  }
  human = new window.Human.Human(humanConfig);
  await human.load();
  await human.warmup();
  return human;
}

async function checkFrame() {
  if (!running || checking) return;
  checking = true;

  try {
    const detection = await human.detect(video);
    if (!running) return;

    const faces = Array.isArray(detection.face) ? detection.face : [];

    if (faces.length === 0) {
      setStatus('No face in view yet. Look towards the camera.');
    } else if (faces.length > 1) {
      setStatus('Please make sure only one person is in the frame.');
    } else {
      const demographic = makeDemographicResult(faces[0]);
      if (demographic) {
        completeDetection(demographic);
        return;
      }
      setStatus('Face detected. Hold still for a moment…');
    }
  } catch (error) {
    console.error('Detection error:', error);
    stopCameraTracks();
    showCameraPlaceholder('Camera unavailable');
    setStatus(error.message || 'Detection failed. Please try again.');
    stopButton.textContent = 'Back to welcome';
    stopButton.dataset.mode = 'back';
  } finally {
    checking = false;
  }

  if (running) checkTimer = window.setTimeout(checkFrame, CHECK_EVERY_MS);
}

async function startCamera() {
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
      throw new Error('Camera access requires HTTPS or localhost in a supported browser.');
    }

    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: 'user' },
        width: { ideal: 720 },
        height: { ideal: 540 },
      },
    });

    video.srcObject = stream;
    await video.play();
    cameraFrame.classList.add('active');
    setStatus('Loading the detection model…');

    await getHuman();
    running = true;
    setStatus('Camera ready. Looking for one face…');
    checkFrame();
  } catch (error) {
    console.error('Camera start error:', error);
    stopCameraTracks();
    showCameraPlaceholder('Camera unavailable');
    setStatus(error.message || 'Could not start the camera.');
    stopButton.textContent = 'Back to welcome';
    stopButton.dataset.mode = 'back';
  }
}

startButton.addEventListener('click', startCamera);
stopButton.addEventListener('click', resetForWelcome);
window.addEventListener('christmas-slideshow-opened', stopCameraTracks);

document.addEventListener('visibilitychange', () => {
  if (document.hidden && stream) {
    stopCameraTracks();
    showCameraPlaceholder('Camera paused');
    setStatus('Camera stopped because the page is no longer visible.');
    stopButton.textContent = 'Back to welcome';
    stopButton.dataset.mode = 'back';
  }
});
window.addEventListener('pagehide', stopCameraTracks);
