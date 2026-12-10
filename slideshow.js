'use strict';

/*
 * Christmas Moment slideshow controller.
 * Content is loaded from slideshows/manifest.json and scenario JSON files.
 * The camera detection code emits `demographic-detected`; this controller
 * prepares the matching story and opens it when the user taps the reveal CTA.
 */
(() => {
  const elements = {
    revealContinue: document.getElementById('reveal-continue-button'),
    storyTitle: document.getElementById('story-series-title'),
    dots: document.getElementById('slide-dots'),
    viewport: document.getElementById('slide-viewport'),
    slide: document.getElementById('story-slide'),
    eyebrow: document.querySelector('.slide-eyebrow'),
    title: document.getElementById('slide-title'),
    text: document.getElementById('slide-text'),
    imageWrap: document.getElementById('slide-image-wrap'),
    image: document.getElementById('slide-image'),
    questionArea: document.getElementById('question-area'),
    questionPrompt: document.getElementById('question-prompt'),
    answers: document.getElementById('answer-options'),
    feedback: document.getElementById('slide-feedback'),
    swipeHint: document.querySelector('.slide-swipe-hint'),
    giftFinale: document.getElementById('gift-finale'),
    giftEnvelopeStage: document.getElementById('gift-envelope-stage'),
    giftEnvelopeButton: document.getElementById('gift-envelope-button'),
    giftEnvelopeFlap: document.getElementById('gift-envelope-flap'),
    giftReveal: document.getElementById('gift-reveal'),
    giftTitle: document.getElementById('gift-title'),
    giftImage: document.getElementById('gift-image'),
    giftImageError: document.getElementById('gift-image-error'),
    giftMessage: document.getElementById('gift-message'),
  };

  const TEMPLATE_PATH = 'slideshows/template.json';
  const QUESTION_AUTO_ADVANCE_DELAY_MS = 1000;
  let profile = null;
  let configPromise = null;
  let activeConfig = null;
  let activeIndex = 0;
  let furthestUnlockedIndex = 0;
  let attemptedWrongAnswers = new Map();
  let correctlyAnswered = new Set();
  let swipeStart = null;
  let swipeTransitioning = false;
  let swipeTransitionTimer = null;
  let configNotice = '';
  let giftOpening = false;
  let giftRevealFallback = null;
  let questionAutoAdvanceTimer = null;

  async function fetchJSON(path) {
    const response = await fetch(path, { cache: 'no-store' });
    if (!response.ok) {
      throw new Error(`Could not load ${path} (${response.status}).`);
    }
    return response.json();
  }

  function validateConfig(config) {
    if (
      !config ||
      typeof config !== 'object' ||
      Array.isArray(config) ||
      !Array.isArray(config.slides) ||
      config.slides.length === 0
    ) {
      throw new Error('The slideshow configuration needs a non-empty slides array.');
    }

    if (config.storyTitle !== undefined && typeof config.storyTitle !== 'string') {
      throw new Error('storyTitle must be a string.');
    }

    if (!config.gift || typeof config.gift !== 'object' || Array.isArray(config.gift)) {
      throw new Error('This scenario needs a gift object for its final envelope reveal.');
    }

    if (
      typeof config.gift.image !== 'string' ||
      !config.gift.image.trim() ||
      !/\.png(?:[?#].*)?$/i.test(config.gift.image)
    ) {
      throw new Error('gift.image must point to a PNG file.');
    }

    for (const field of ['title', 'message', 'imageAlt']) {
      if (config.gift[field] !== undefined && typeof config.gift[field] !== 'string') {
        throw new Error(`gift.${field} must be a string.`);
      }
    }

    const ids = new Set();

    config.slides.forEach((slide, index) => {
      const label = `Slide ${index + 1}`;

      if (!slide || typeof slide !== 'object' || Array.isArray(slide)) {
        throw new Error(`${label} must be an object.`);
      }

      if (typeof slide.id !== 'string' || !slide.id.trim()) {
        throw new Error(`${label} needs a non-empty id.`);
      }

      if (ids.has(slide.id)) {
        throw new Error(`The slide id "${slide.id}" is used more than once.`);
      }

      ids.add(slide.id);

      if (typeof slide.title !== 'string' || !slide.title.trim()) {
        throw new Error(`${label} is missing a title.`);
      }

      if (slide.text !== undefined && typeof slide.text !== 'string') {
        throw new Error(`${label} text must be a string.`);
      }

      // These fields remain valid for story slides. Question slides do not render them.
      for (const field of ['eyebrow', 'image', 'imageAlt']) {
        if (slide[field] !== undefined && typeof slide[field] !== 'string') {
          throw new Error(`${label} ${field} must be a string.`);
        }
      }

      const type = slide.type;

      if (!['story', 'question'].includes(type)) {
        throw new Error(`${label} needs type "story" or "question".`);
      }

      if (type === 'question') {
        if (typeof slide.prompt !== 'string' || !slide.prompt.trim()) {
          throw new Error(`${label} is missing its question prompt.`);
        }

        if (!Array.isArray(slide.options) || slide.options.length < 2 || slide.options.length > 4) {
          throw new Error(`${label} must provide between 2 and 4 answer options.`);
        }

        const values = slide.options.map((option) => option && String(option.value));

        if (
          slide.options.some((option) =>
            !option ||
            typeof option.label !== 'string' ||
            !option.label.trim() ||
            !['string', 'number'].includes(typeof option.value) ||
            String(option.value).trim() === ''
          )
        ) {
          throw new Error(`${label} options need a label and a value.`);
        }

        if (new Set(values).size !== values.length) {
          throw new Error(`${label} answer option values must be unique.`);
        }

        if (!values.includes(String(slide.correctAnswer))) {
          throw new Error(`${label} correctAnswer must match one of its option values.`);
        }
      }
    });

    return config;
  }

  async function loadScenarioConfig(result) {
    let manifest;

    try {
      manifest = await fetchJSON('slideshows/manifest.json');
    } catch (manifestError) {
      configNotice = `The scenario manifest could not be loaded, so the template is shown instead. ${manifestError.message}`;
      return validateConfig(await fetchJSON(TEMPLATE_PATH));
    }

    const scenarioPath = manifest?.scenarios?.[result?.segmentKey] || manifest?.default || 'template.json';
    const path = scenarioPath.startsWith('slideshows/') ? scenarioPath : `slideshows/${scenarioPath}`;

    try {
      return validateConfig(await fetchJSON(path));
    } catch (scenarioError) {
      if (path === TEMPLATE_PATH) throw scenarioError;
      configNotice = `This scenario file could not be used, so the template is shown instead. ${scenarioError.message}`;
      return validateConfig(await fetchJSON(TEMPLATE_PATH));
    }
  }

  function clearQuestionAutoAdvance() {
    if (questionAutoAdvanceTimer !== null) {
      window.clearTimeout(questionAutoAdvanceTimer);
      questionAutoAdvanceTimer = null;
    }
  }

  function setFeedback(message, kind = '') {
    elements.feedback.textContent = message || '';
    elements.feedback.classList.remove('is-correct', 'is-error', 'is-note');
    if (kind) elements.feedback.classList.add(`is-${kind}`);
    elements.feedback.classList.toggle('has-message', Boolean(message));
  }

  function makeDot(index, slide) {
    const dot = document.createElement('span');
    dot.className = 'slide-dot';
    dot.setAttribute('aria-hidden', 'true');
    dot.classList.toggle('is-active', index === activeIndex);
    dot.classList.toggle('is-complete', index < activeIndex);
    dot.title = `Slide ${index + 1}: ${slide.title}`;
    return dot;
  }

  function renderDots() {
    elements.dots.replaceChildren();
    elements.dots.setAttribute('aria-valuemax', String(activeConfig.slides.length));
    elements.dots.setAttribute('aria-valuenow', String(activeIndex + 1));
    elements.dots.setAttribute('aria-valuetext', `Slide ${activeIndex + 1} of ${activeConfig.slides.length}`);
    activeConfig.slides.forEach((slide, index) => {
      elements.dots.appendChild(makeDot(index, slide));
    });
  }

  function updateNavigation() {
    const slide = activeConfig.slides[activeIndex];
    const isQuestion = (slide.type || 'story') === 'question';
    const isCorrect = correctlyAnswered.has(slide.id || String(activeIndex));
    const atEnd = activeIndex === activeConfig.slides.length - 1;

    renderDots();

    // Keep the question slide limited to its title, prompt and answer options.
    elements.swipeHint.classList.toggle('hidden', isQuestion);

    if (isQuestion && !isCorrect) {
      elements.swipeHint.textContent = 'Choose the right answer to unlock the next slide';
    } else if (atEnd) {
      elements.swipeHint.textContent = 'Swipe to finish';
    } else {
      elements.swipeHint.textContent = 'SWIPE →';
    }
  }

  function renderAnswerOptions(slide, key) {
    elements.answers.replaceChildren();

    const wrongAnswers = attemptedWrongAnswers.get(key) || new Set();
    const alreadyCorrect = correctlyAnswered.has(key);

    slide.options.forEach((option, index) => {
      const value = String(option.value);
      const isWrong = wrongAnswers.has(value);
      const isCorrect = alreadyCorrect && value === String(slide.correctAnswer);

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'answer-option';
      button.disabled = alreadyCorrect || isWrong;
      button.setAttribute('aria-pressed', String(isCorrect));
      button.classList.toggle('is-wrong', isWrong);
      button.classList.toggle('is-correct', isCorrect);

      const letter = document.createElement('span');
      letter.className = 'answer-letter';
      letter.textContent = String.fromCharCode(65 + index);

      const label = document.createElement('span');
      label.className = 'answer-label';
      label.textContent = option.label;

      const status = document.createElement('span');
      status.className = 'answer-status';
      status.setAttribute('aria-hidden', 'true');
      status.textContent = isCorrect ? '✓' : isWrong ? '×' : '';

      button.append(letter, label, status);

      button.addEventListener('click', () => {
        if (correctlyAnswered.has(key) || wrongAnswers.has(value)) return;

        if (value === String(slide.correctAnswer)) {
          correctlyAnswered.add(key);

          if (activeIndex < activeConfig.slides.length - 1) {
            furthestUnlockedIndex = Math.max(
              furthestUnlockedIndex,
              activeIndex + 1
            );
          }

          // A correct answer unlocks navigation without displaying feedback text.
          // Automatically advance after one second, provided the visitor is
          // still on this question slide.
          renderAnswerOptions(slide, key);
          updateNavigation();
          clearQuestionAutoAdvance();

          const answeredSlideIndex = activeIndex;
          questionAutoAdvanceTimer = window.setTimeout(() => {
            questionAutoAdvanceTimer = null;

            if (
              !activeConfig ||
              activeIndex !== answeredSlideIndex ||
              !correctlyAnswered.has(key)
            ) {
              return;
            }

            goForward();
          }, QUESTION_AUTO_ADVANCE_DELAY_MS);
          return;
        }

        // A wrong answer is marked and disabled, with no feedback message.
        wrongAnswers.add(value);
        attemptedWrongAnswers.set(key, wrongAnswers);

        button.disabled = true;
        button.classList.add('is-wrong', 'is-wobbling');

        status.textContent = '×';
        button.setAttribute('aria-pressed', 'false');

        button.addEventListener(
          'animationend',
          () => button.classList.remove('is-wobbling'),
          { once: true }
        );
      });

      elements.answers.appendChild(button);
    });
  }

  function renderSlide(direction = 'next') {
    const slide = activeConfig.slides[activeIndex];
    const type = slide.type || 'story';
    const key = slide.id || String(activeIndex);
    const isQuestion = type === 'question';
    const isClosing = slide.id === 'closing';

    elements.slide.classList.remove(
      'slide-enter-next',
      'slide-enter-previous'
    );

    void elements.slide.offsetWidth;

    elements.slide.classList.add(
      direction === 'previous'
        ? 'slide-enter-previous'
        : 'slide-enter-next'
    );

    // Hide eyebrow on question and closing slides.
    elements.eyebrow.classList.toggle(
      'hidden',
      isQuestion || isClosing
    );

    if (!isQuestion && !isClosing) {
      elements.eyebrow.textContent =
        slide.eyebrow || 'A LITTLE CHRISTMAS STORY';
    }

    // Display the title on every slide.
    elements.title.textContent = slide.title;

    // Display text on story and closing slides.
    elements.text.textContent = isQuestion ? '' : (slide.text || '');

    elements.text.classList.toggle(
      'hidden',
      isQuestion || !slide.text
    );

    // Closing slides never display images.
    if (!isQuestion && !isClosing && slide.image) {
      elements.image.src = slide.image;
      elements.image.alt = slide.imageAlt || '';
      elements.imageWrap.classList.remove('hidden');
    } else {
      elements.image.removeAttribute('src');
      elements.image.alt = '';
      elements.imageWrap.classList.add('hidden');
    }

    elements.questionArea.classList.toggle('hidden', !isQuestion);

    // Hide feedback on question and closing slides.
    elements.feedback.classList.toggle(
      'hidden',
      isQuestion || isClosing
    );

    if (isQuestion) {
      elements.questionPrompt.textContent = slide.prompt;
      renderAnswerOptions(slide, key);
      setFeedback('');
    } else if (configNotice && !isClosing) {
      setFeedback(configNotice, 'note');
    } else {
      setFeedback('');
    }

    updateNavigation();
  }

  function goToSlide(index, direction) {
    if (!activeConfig || index < 0 || index >= activeConfig.slides.length || index > furthestUnlockedIndex) return;
    clearQuestionAutoAdvance();
    const previousIndex = activeIndex;
    activeIndex = index;
    renderSlide(direction || (index < previousIndex ? 'previous' : 'next'));
    elements.viewport.focus({ preventScroll: true });
  }

  function goForward() {
    if (!activeConfig) return;

    const slide = activeConfig.slides[activeIndex];
    const isQuestion = (slide.type || 'story') === 'question';
    const key = slide.id || String(activeIndex);

    if (isQuestion && !correctlyAnswered.has(key)) return;

    if (activeIndex === activeConfig.slides.length - 1) {
      finishSlideshow();
      return;
    }

    furthestUnlockedIndex = Math.max(furthestUnlockedIndex, activeIndex + 1);
    goToSlide(activeIndex + 1, 'next');
  }

  function goBack() {
    if (activeIndex > 0) goToSlide(activeIndex - 1, 'previous');
  }

  function canNavigateForward() {
    if (!activeConfig) return false;

    const slide = activeConfig.slides[activeIndex];
    const key = slide.id || String(activeIndex);
    const isQuestion = (slide.type || 'story') === 'question';

    return !isQuestion || correctlyAnswered.has(key);
  }

  function clearSlideMotion() {
    elements.slide.classList.remove('is-dragging', 'is-settling');
    elements.slide.style.removeProperty('transform');
    elements.slide.style.removeProperty('opacity');
  }

  function settleDraggedSlide(targetX, onComplete) {
    if (swipeTransitionTimer !== null) {
      window.clearTimeout(swipeTransitionTimer);
      swipeTransitionTimer = null;
    }

    swipeTransitioning = true;
    elements.slide.classList.remove('is-dragging');
    elements.slide.classList.add('is-settling');
    void elements.slide.offsetWidth;
    elements.slide.style.transform = `translate3d(${targetX}px, 0, 0)`;
    elements.slide.style.opacity = targetX === 0 ? '1' : '0.86';

    let completed = false;

    function finish() {
      if (completed) return;
      completed = true;
      elements.slide.removeEventListener('transitionend', handleTransitionEnd);

      if (swipeTransitionTimer !== null) {
        window.clearTimeout(swipeTransitionTimer);
        swipeTransitionTimer = null;
      }

      clearSlideMotion();
      swipeTransitioning = false;

      if (typeof onComplete === 'function') onComplete();
    }

    function handleTransitionEnd(event) {
      if (event.target === elements.slide && event.propertyName === 'transform') finish();
    }

    elements.slide.addEventListener('transitionend', handleTransitionEnd);

    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      finish();
    } else {
      swipeTransitionTimer = window.setTimeout(finish, 380);
    }
  }

  function transitionToSlide(direction) {
    if (!activeConfig || swipeTransitioning) return;

    const viewportWidth = Math.max(1, elements.viewport.clientWidth);
    const movingForward = direction === 'next';

    if (movingForward && !canNavigateForward()) {
      settleDraggedSlide(0);
      return;
    }

    if (!movingForward && activeIndex === 0) {
      settleDraggedSlide(0);
      return;
    }

    // The final slide transitions out before the gift finale is revealed.
    if (movingForward && activeIndex === activeConfig.slides.length - 1) {
      settleDraggedSlide(-viewportWidth, goForward);
      return;
    }

    if (swipeTransitionTimer !== null) {
      window.clearTimeout(swipeTransitionTimer);
      swipeTransitionTimer = null;
    }

    const outgoing = elements.slide.cloneNode(true);
    outgoing.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'));
    outgoing.removeAttribute('id');
    outgoing.classList.remove(
      'slide-enter-next',
      'slide-enter-previous',
      'is-dragging',
      'is-settling'
    );
    outgoing.classList.add('slide-transition-clone');
    outgoing.style.transform = elements.slide.style.transform || 'translate3d(0, 0, 0)';
    outgoing.style.opacity = elements.slide.style.opacity || '1';
    elements.viewport.appendChild(outgoing);

    swipeTransitioning = true;
    const nextIndex = activeIndex + (movingForward ? 1 : -1);

    // Unlock the next slide before calling goToSlide().
    if (movingForward) {
      furthestUnlockedIndex = Math.max(furthestUnlockedIndex, nextIndex);
    }

    goToSlide(nextIndex, direction);

    // Render the incoming slide just outside the viewport, then animate both
    // slides together for a continuous, finger-like transition.
    elements.slide.classList.remove(
      'slide-enter-next',
      'slide-enter-previous',
      'is-dragging'
    );
    elements.slide.style.transform = `translate3d(${movingForward ? viewportWidth : -viewportWidth}px, 0, 0)`;
    elements.slide.style.opacity = '1';
    void elements.slide.offsetWidth;
    elements.slide.classList.add('is-settling');
    elements.slide.style.transform = 'translate3d(0, 0, 0)';

    void outgoing.offsetWidth;
    outgoing.classList.add('is-leaving');
    outgoing.style.transform = `translate3d(${movingForward ? -viewportWidth : viewportWidth}px, 0, 0)`;
    outgoing.style.opacity = '0.86';

    let completed = false;

    function finishTransition() {
      if (completed) return;
      completed = true;
      outgoing.removeEventListener('transitionend', handleTransitionEnd);
      outgoing.remove();

      if (swipeTransitionTimer !== null) {
        window.clearTimeout(swipeTransitionTimer);
        swipeTransitionTimer = null;
      }

      clearSlideMotion();
      swipeTransitioning = false;
    }

    function handleTransitionEnd(event) {
      if (event.target === outgoing && event.propertyName === 'transform') finishTransition();
    }

    outgoing.addEventListener('transitionend', handleTransitionEnd);

    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      finishTransition();
    } else {
      swipeTransitionTimer = window.setTimeout(finishTransition, 380);
    }
  }

  function finishSlideshow() {
    if (!activeConfig) return;

    clearQuestionAutoAdvance();

    // The finale is part of the same screen. The visitor taps the floating
    // envelope, then the sector-specific PNG gift is revealed.
    elements.slide.classList.remove('slide-enter-next', 'slide-enter-previous');
    elements.storyTitle.textContent = 'A LITTLE GIFT FOR YOU';
    elements.storyTitle.classList.add('hidden');
    elements.dots.classList.add('hidden');
    elements.viewport.classList.add('hidden');
    elements.feedback.classList.add('hidden');
    elements.swipeHint.classList.add('hidden');
    elements.giftEnvelopeStage.classList.remove('hidden');
    elements.giftReveal.classList.add('hidden');
    elements.giftFinale.classList.remove('hidden');
    elements.giftEnvelopeButton.disabled = false;
    elements.giftEnvelopeButton.classList.remove('is-opening');

    // Keep the configured gift copy, but do not display its title or message.
    elements.giftTitle.textContent = activeConfig.gift.title || 'A little gift for you.';
    elements.giftMessage.textContent = activeConfig.gift.message || '';
    elements.giftTitle.classList.add('hidden');
    elements.giftMessage.classList.add('hidden');

    elements.giftImage.removeAttribute('src');
    elements.giftImage.classList.remove('hidden');
    elements.giftImageError.classList.add('hidden');
    elements.giftImage.alt = activeConfig.gift.imageAlt || 'Your Christmas present';
    giftOpening = false;

    if (giftRevealFallback !== null) {
      window.clearTimeout(giftRevealFallback);
      giftRevealFallback = null;
    }

    window.demographicResult = null;
    profile = null;
    configPromise = null;
  }

  function revealGift() {
    if (!giftOpening || !activeConfig?.gift) return;

    giftOpening = false;

    if (giftRevealFallback !== null) {
      window.clearTimeout(giftRevealFallback);
      giftRevealFallback = null;
    }

    elements.giftEnvelopeStage.classList.add('hidden');
    elements.giftReveal.classList.remove('hidden');
    elements.giftReveal.classList.remove('gift-reveal-enter');
    void elements.giftReveal.offsetWidth;
    elements.giftReveal.classList.add('gift-reveal-enter');
    elements.giftImage.classList.remove('hidden');
    elements.giftImageError.classList.add('hidden');
    elements.giftImage.src = activeConfig.gift.image;
  }

  function openGift() {
    if (giftOpening || !activeConfig?.gift) return;

    giftOpening = true;
    elements.giftEnvelopeButton.disabled = true;
    elements.giftEnvelopeButton.setAttribute('aria-expanded', 'true');
    elements.giftEnvelopeButton.classList.add('is-opening');

    elements.giftEnvelopeFlap.addEventListener('animationend', (event) => {
      if (event.target === elements.giftEnvelopeFlap && event.animationName === 'gift-flap-open') {
        revealGift();
      }
    }, { once: true });

    // The fallback also covers browsers that suppress animation events.
    giftRevealFallback = window.setTimeout(revealGift, 1100);
  }

  function renderLoadError(error) {
    activeConfig = {
      storyTitle: 'A CHRISTMAS MOMENT',
      gift: {
        image: 'assets/gifts/placeholder.png',
        title: 'A little gift for you.',
        message: 'Merry Christmas!',
        imageAlt: 'A Christmas present illustration',
      },
      slides: [{
        id: 'configuration-error',
        type: 'story',
        eyebrow: 'A LITTLE PAUSE',
        title: 'Your story is nearly ready.',
        text: `The slideshow configuration could not be loaded. ${error.message} Check the JSON files in the slideshows folder, then refresh this page.`,
      }],
    };

    activeIndex = 0;
    furthestUnlockedIndex = 0;
    elements.storyTitle.textContent = activeConfig.storyTitle;
    renderSlide();
  }

  async function openSlideshow() {
    if (!profile) return;

    clearQuestionAutoAdvance();
    elements.revealContinue.disabled = true;
    window.dispatchEvent(new CustomEvent('christmas-slideshow-opened'));
    window.showChristmasScreen?.('slideshow');
    elements.giftFinale.classList.add('hidden');
    elements.dots.classList.remove('hidden');
    elements.viewport.classList.remove('hidden');
    elements.feedback.classList.remove('hidden');
    elements.swipeHint.classList.remove('hidden');

    // Restore these elements when a new slideshow starts.
    elements.storyTitle.classList.remove('hidden');
    elements.giftTitle.classList.remove('hidden');
    elements.giftMessage.classList.remove('hidden');

    elements.storyTitle.textContent = 'A CHRISTMAS MOMENT';
    elements.title.textContent = 'Preparing your story…';
    elements.text.textContent = 'Gathering a little festive magic.';
    elements.dots.replaceChildren();
    setFeedback('');

    try {
      activeConfig = await (configPromise || loadScenarioConfig(profile));
      activeIndex = 0;
      furthestUnlockedIndex = 0;
      attemptedWrongAnswers = new Map();
      correctlyAnswered = new Set();
      swipeStart = null;
      swipeTransitioning = false;
      clearSlideMotion();
      elements.viewport.querySelectorAll('.slide-transition-clone').forEach((node) => node.remove());
      elements.storyTitle.textContent = activeConfig.storyTitle || 'A CHRISTMAS MOMENT';
      renderSlide();
    } catch (error) {
      console.error('Slideshow configuration error:', error);
      renderLoadError(error);
    } finally {
      elements.revealContinue.disabled = false;
    }
  }

  function isInteractiveTarget(target) {
    return target instanceof Element && Boolean(target.closest(
      'button, a, input, textarea, select, [role="button"], [contenteditable="true"]'
    ));
  }

  elements.revealContinue.addEventListener('click', openSlideshow);
  elements.giftEnvelopeButton.addEventListener('click', openGift);

  elements.giftImage.addEventListener('error', () => {
    elements.giftImage.classList.add('hidden');
    elements.giftImageError.classList.remove('hidden');
  });

  // Pointer-based navigation supports mouse, touch and stylus. Vertical
  // movement remains native scrolling; horizontal movement drives the slide.
  elements.viewport.addEventListener('pointerdown', (event) => {
    if (!activeConfig || swipeTransitioning || event.isPrimary === false) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (isInteractiveTarget(event.target)) return;

    swipeStart = {
      x: event.clientX,
      y: event.clientY,
      startTime: performance.now(),
      pointerId: event.pointerId,
      horizontal: false,
      vertical: false,
    };
  });

  elements.viewport.addEventListener('pointermove', (event) => {
    if (!swipeStart || swipeStart.pointerId !== event.pointerId || swipeTransitioning) return;

    const deltaX = event.clientX - swipeStart.x;
    const deltaY = event.clientY - swipeStart.y;
    const absX = Math.abs(deltaX);
    const absY = Math.abs(deltaY);

    if (swipeStart.vertical) return;

    if (!swipeStart.horizontal) {
      if (absY > 12 && absY > absX * 1.15) {
        swipeStart.vertical = true;
        return;
      }

      if (absX < 8 || absX < absY * 1.15) return;

      swipeStart.horizontal = true;
      elements.slide.classList.remove('slide-enter-next', 'slide-enter-previous');
      elements.slide.classList.add('is-dragging');

      // Capture only after a horizontal gesture is established. This avoids
      // interfering with the browser's normal vertical scrolling behaviour.
      try {
        elements.viewport.setPointerCapture(event.pointerId);
      } catch (error) {
        // Pointer capture is optional; the gesture can still complete without it.
      }
    }

    if (event.cancelable) event.preventDefault();

    const viewportWidth = Math.max(1, elements.viewport.clientWidth);
    const canMove = deltaX < 0 ? canNavigateForward() : activeIndex > 0;
    const visualDelta = deltaX * (canMove ? 1 : 0.22);
    const progress = Math.min(Math.abs(visualDelta) / viewportWidth, 1);

    elements.slide.style.transform = `translate3d(${visualDelta}px, 0, 0)`;
    elements.slide.style.opacity = String(1 - progress * 0.16);
  });

  elements.viewport.addEventListener('pointerup', (event) => {
    if (!swipeStart || swipeStart.pointerId !== event.pointerId) return;

    const gesture = swipeStart;
    swipeStart = null;

    const deltaX = event.clientX - gesture.x;
    const deltaY = event.clientY - gesture.y;
    const absX = Math.abs(deltaX);
    const absY = Math.abs(deltaY);
    const elapsed = Math.max(1, performance.now() - gesture.startTime);

    if (gesture.horizontal) {
      const viewportWidth = Math.max(1, elements.viewport.clientWidth);
      const swipeThreshold = Math.min(90, Math.max(48, viewportWidth * 0.18));
      const velocity = absX / elapsed;
      const completedSwipe = absX >= swipeThreshold || (absX >= 26 && velocity >= 0.55);

      if (!completedSwipe) {
        settleDraggedSlide(0);
        return;
      }

      const direction = deltaX < 0 ? 'next' : 'previous';
      const allowed = direction === 'next'
        ? canNavigateForward()
        : activeIndex > 0;

      if (!allowed) {
        settleDraggedSlide(0);
        return;
      }

      transitionToSlide(direction);
      return;
    }

    // A vertical gesture belongs to the scroll container, not navigation.
    if (gesture.vertical || absY > 10 || absX > 10 || elapsed > 350) return;

    // Tapping either half of the slide viewport changes the page. Answer
    // buttons and other interactive controls are excluded at pointerdown.
    const rect = elements.viewport.getBoundingClientRect();

    if (
      event.clientX < rect.left || event.clientX > rect.right ||
      event.clientY < rect.top || event.clientY > rect.bottom
    ) return;

    if (event.clientX >= rect.left + rect.width / 2) {
      goForward();
    } else {
      goBack();
    }
  });

  elements.viewport.addEventListener('pointercancel', (event) => {
    if (!swipeStart || swipeStart.pointerId !== event.pointerId) return;

    const wasDragging = swipeStart.horizontal;
    swipeStart = null;

    if (wasDragging) settleDraggedSlide(0);
  });

  elements.viewport.addEventListener('keydown', (event) => {
    if (swipeTransitioning) return;

    if (event.key === 'ArrowRight') {
      event.preventDefault();
      goForward();
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      goBack();
    }
  });

  elements.viewport.addEventListener('wheel', (event) => {
    if (swipeTransitioning) return;

    const horizontalDelta = Math.abs(event.deltaX) > Math.abs(event.deltaY)
      ? event.deltaX
      : (event.shiftKey ? event.deltaY : 0);

    if (Math.abs(horizontalDelta) < 18) return;

    event.preventDefault();

    if (horizontalDelta > 0) goForward();
    else goBack();
  }, { passive: false });

  window.addEventListener('demographic-detected', (event) => {
    profile = event.detail || window.demographicResult || null;
    configNotice = '';
    configPromise = profile ? loadScenarioConfig(profile) : null;

    if (configPromise) {
      configPromise.catch((error) => console.error('Could not prepare slideshow:', error));
    }
  });
})();
