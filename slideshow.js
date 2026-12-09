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
  let profile = null;
  let configPromise = null;
  let activeConfig = null;
  let activeIndex = 0;
  let furthestUnlockedIndex = 0;
  let attemptedWrongAnswers = new Map();
  let correctlyAnswered = new Set();
  let swipeStart = null;
  let configNotice = '';
  let giftOpening = false;
  let giftRevealFallback = null;

  async function fetchJSON(path) {
    const response = await fetch(path, { cache: 'no-store' });
    if (!response.ok) {
      throw new Error(`Could not load ${path} (${response.status}).`);
    }
    return response.json();
  }

  function validateConfig(config) {
    if (!config || typeof config !== 'object' || Array.isArray(config) || !Array.isArray(config.slides) || config.slides.length === 0) {
      throw new Error('The slideshow configuration needs a non-empty slides array.');
    }
    if (config.storyTitle !== undefined && typeof config.storyTitle !== 'string') {
      throw new Error('storyTitle must be a string.');
    }
    if (!config.gift || typeof config.gift !== 'object' || Array.isArray(config.gift)) {
      throw new Error('This scenario needs a gift object for its final envelope reveal.');
    }
    if (typeof config.gift.image !== 'string' || !config.gift.image.trim() || !/\.png(?:[?#].*)?$/i.test(config.gift.image)) {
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
      if (!slide || typeof slide !== 'object' || Array.isArray(slide)) throw new Error(`${label} must be an object.`);
      if (typeof slide.id !== 'string' || !slide.id.trim()) throw new Error(`${label} needs a non-empty id.`);
      if (ids.has(slide.id)) throw new Error(`The slide id "${slide.id}" is used more than once.`);
      ids.add(slide.id);
      if (typeof slide.title !== 'string' || !slide.title.trim()) throw new Error(`${label} is missing a title.`);
      if (slide.text !== undefined && typeof slide.text !== 'string') throw new Error(`${label} text must be a string.`);
      for (const field of ['eyebrow', 'image', 'imageAlt', 'correctFeedback', 'incorrectFeedback']) {
        if (slide[field] !== undefined && typeof slide[field] !== 'string') throw new Error(`${label} ${field} must be a string.`);
      }

      const type = slide.type;
      if (!['story', 'question'].includes(type)) throw new Error(`${label} needs type "story" or "question".`);

      if (type === 'question') {
        if (typeof slide.prompt !== 'string' || !slide.prompt.trim()) throw new Error(`${label} is missing its question prompt.`);
        if (!Array.isArray(slide.options) || slide.options.length < 2 || slide.options.length > 4) {
          throw new Error(`${label} must provide between 2 and 4 answer options.`);
        }
        const values = slide.options.map((option) => option && String(option.value));
        if (slide.options.some((option) => !option || typeof option.label !== 'string' || !option.label.trim() || !['string', 'number'].includes(typeof option.value) || String(option.value).trim() === '')) {
          throw new Error(`${label} options need a label and a value.`);
        }
        if (new Set(values).size !== values.length) throw new Error(`${label} answer option values must be unique.`);
        if (!values.includes(String(slide.correctAnswer))) throw new Error(`${label} correctAnswer must match one of its option values.`);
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
    if (isQuestion && !isCorrect) {
      elements.swipeHint.textContent = 'Choose the right answer to unlock the next slide';
    } else if (atEnd) {
      elements.swipeHint.textContent = 'Swipe to finish';
    } else {
      elements.swipeHint.textContent = 'Swipe to continue';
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
            furthestUnlockedIndex = Math.max(furthestUnlockedIndex, activeIndex + 1);
          }
          setFeedback(slide.correctFeedback || 'That is right. A little more Christmas magic awaits.', 'correct');
          renderAnswerOptions(slide, key);
          updateNavigation();
          return;
        }

        wrongAnswers.add(value);
        attemptedWrongAnswers.set(key, wrongAnswers);
        button.disabled = true;
        button.classList.add('is-wrong', 'is-wobbling');
        status.textContent = '×';
        button.setAttribute('aria-pressed', 'false');
        button.addEventListener('animationend', () => button.classList.remove('is-wobbling'), { once: true });
        setFeedback(slide.incorrectFeedback || 'Not quite. That answer is closed. Try another one.', 'error');
      });

      elements.answers.appendChild(button);
    });
  }

  function renderSlide(direction = 'next') {
    const slide = activeConfig.slides[activeIndex];
    const type = slide.type || 'story';
    const key = slide.id || String(activeIndex);
    const isQuestion = type === 'question';
    const isCorrect = correctlyAnswered.has(key);

    elements.slide.classList.remove('slide-enter-next', 'slide-enter-previous');
    void elements.slide.offsetWidth;
    elements.slide.classList.add(direction === 'previous' ? 'slide-enter-previous' : 'slide-enter-next');

    elements.eyebrow.textContent = slide.eyebrow || (isQuestion ? 'A LITTLE CHRISTMAS QUIZ' : 'A LITTLE CHRISTMAS STORY');
    elements.title.textContent = slide.title;
    elements.text.textContent = slide.text || '';
    elements.text.classList.toggle('hidden', !slide.text);

    if (slide.image) {
      elements.image.src = slide.image;
      elements.image.alt = slide.imageAlt || '';
      elements.imageWrap.classList.remove('hidden');
    } else {
      elements.image.removeAttribute('src');
      elements.image.alt = '';
      elements.imageWrap.classList.add('hidden');
    }

    elements.questionArea.classList.toggle('hidden', !isQuestion);
    if (isQuestion) {
      elements.questionPrompt.textContent = slide.prompt;
      renderAnswerOptions(slide, key);
      if (isCorrect) {
        setFeedback(slide.correctFeedback || 'That is the right answer. The next page is waiting.', 'correct');
      } else if (configNotice) {
        setFeedback(configNotice, 'note');
      } else {
        setFeedback('');
      }
    } else if (configNotice) {
      setFeedback(configNotice, 'note');
    } else {
      setFeedback('');
    }

    updateNavigation();
  }

  function goToSlide(index, direction) {
    if (!activeConfig || index < 0 || index >= activeConfig.slides.length || index > furthestUnlockedIndex) return;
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

  function finishSlideshow() {
    if (!activeConfig) return;

    // The finale is part of the same screen. The visitor taps the floating
    // envelope, then the sector-specific PNG gift is revealed.
    elements.slide.classList.remove('slide-enter-next', 'slide-enter-previous');
    elements.storyTitle.textContent = 'A LITTLE GIFT FOR YOU';
    elements.dots.classList.add('hidden');
    elements.viewport.classList.add('hidden');
    elements.feedback.classList.add('hidden');
    elements.swipeHint.classList.add('hidden');
    elements.giftEnvelopeStage.classList.remove('hidden');
    elements.giftReveal.classList.add('hidden');
    elements.giftFinale.classList.remove('hidden');
    elements.giftEnvelopeButton.disabled = false;
    elements.giftEnvelopeButton.classList.remove('is-opening');
    elements.giftTitle.textContent = activeConfig.gift.title || 'A little gift for you.';
    elements.giftImage.removeAttribute('src');
    elements.giftImage.classList.remove('hidden');
    elements.giftImageError.classList.add('hidden');
    elements.giftImage.alt = activeConfig.gift.imageAlt || 'Your Christmas present';
    elements.giftMessage.textContent = activeConfig.gift.message || '';
    elements.giftMessage.classList.toggle('hidden', !activeConfig.gift.message);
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
    elements.revealContinue.disabled = true;
    window.dispatchEvent(new CustomEvent('christmas-slideshow-opened'));
    window.showChristmasScreen?.('slideshow');
    elements.giftFinale.classList.add('hidden');
    elements.dots.classList.remove('hidden');
    elements.viewport.classList.remove('hidden');
    elements.feedback.classList.remove('hidden');
    elements.swipeHint.classList.remove('hidden');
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
      elements.storyTitle.textContent = activeConfig.storyTitle || 'A CHRISTMAS MOMENT';
      renderSlide();
    } catch (error) {
      console.error('Slideshow configuration error:', error);
      renderLoadError(error);
    } finally {
      elements.revealContinue.disabled = false;
    }
  }

  elements.revealContinue.addEventListener('click', openSlideshow);
  elements.giftEnvelopeButton.addEventListener('click', openGift);
  elements.giftImage.addEventListener('error', () => {
    elements.giftImage.classList.add('hidden');
    elements.giftImageError.classList.remove('hidden');
  });

  elements.viewport.addEventListener('pointerdown', (event) => {
    swipeStart = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
  });
  elements.viewport.addEventListener('pointerup', (event) => {
    if (!swipeStart || swipeStart.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - swipeStart.x;
    const deltaY = event.clientY - swipeStart.y;
    swipeStart = null;
    if (Math.abs(deltaX) < 48 || Math.abs(deltaX) < Math.abs(deltaY) * 1.15) return;
    if (deltaX < 0) goForward();
    else goBack();
  });
  elements.viewport.addEventListener('pointercancel', () => { swipeStart = null; });
  elements.viewport.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      goForward();
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      goBack();
    }
  });
  elements.viewport.addEventListener('wheel', (event) => {
    const horizontalDelta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : (event.shiftKey ? event.deltaY : 0);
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
