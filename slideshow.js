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
    counter: document.getElementById('slide-counter'),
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
    previous: document.getElementById('slide-previous'),
    check: document.getElementById('slide-check'),
    next: document.getElementById('slide-next'),
  };

  const TEMPLATE_PATH = 'slideshows/template.json';
  let profile = null;
  let configPromise = null;
  let activeConfig = null;
  let activeIndex = 0;
  let furthestUnlockedIndex = 0;
  let selectedAnswers = {};
  let correctlyAnswered = new Set();
  let swipeStart = null;
  let configNotice = '';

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
        if (!Array.isArray(slide.options) || slide.options.length < 1 || slide.options.length > 4) {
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
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = 'slide-dot';
    dot.setAttribute('aria-label', `Go to slide ${index + 1}: ${slide.title}`);
    dot.disabled = index > furthestUnlockedIndex;
    dot.classList.toggle('is-active', index === activeIndex);
    dot.classList.toggle('is-locked', index > furthestUnlockedIndex);
    if (index === activeIndex) dot.setAttribute('aria-current', 'step');
    dot.addEventListener('click', () => {
      if (index <= furthestUnlockedIndex) goToSlide(index);
    });
    return dot;
  }

  function renderDots() {
    elements.dots.replaceChildren();
    activeConfig.slides.forEach((slide, index) => {
      elements.dots.appendChild(makeDot(index, slide));
    });
  }

  function updateNavigation() {
    const slide = activeConfig.slides[activeIndex];
    const isQuestion = (slide.type || 'story') === 'question';
    const isCorrect = correctlyAnswered.has(slide.id || String(activeIndex));
    const atEnd = activeIndex === activeConfig.slides.length - 1;

    elements.counter.textContent = `${String(activeIndex + 1).padStart(2, '0')} / ${String(activeConfig.slides.length).padStart(2, '0')}`;
    elements.previous.disabled = activeIndex === 0;
    elements.next.disabled = isQuestion && !isCorrect;
    elements.next.innerHTML = atEnd
      ? 'Finish <span class="button-arrow" aria-hidden="true">✦</span>'
      : 'Continue <span class="button-arrow" aria-hidden="true">↗</span>';
    elements.check.classList.toggle('hidden', !isQuestion || isCorrect);
    const selected = selectedAnswers[slide.id || String(activeIndex)];
    elements.check.disabled = selected === undefined || selected === null;
    renderDots();
  }

  function renderAnswerOptions(slide, key) {
    elements.answers.replaceChildren();
    const selected = selectedAnswers[key];
    const alreadyCorrect = correctlyAnswered.has(key);

    slide.options.forEach((option, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'answer-option';
      button.disabled = alreadyCorrect;
      button.setAttribute('aria-pressed', String(String(selected) === String(option.value)));
      button.classList.toggle('is-selected', String(selected) === String(option.value));

      const letter = document.createElement('span');
      letter.className = 'answer-letter';
      letter.textContent = String.fromCharCode(65 + index);
      const label = document.createElement('span');
      label.className = 'answer-label';
      label.textContent = option.label;
      button.append(letter, label);

      button.addEventListener('click', () => {
        if (correctlyAnswered.has(key)) return;
        selectedAnswers[key] = option.value;
        setFeedback('');
        renderAnswerOptions(slide, key);
        updateNavigation();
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

  function checkAnswer() {
    if (!activeConfig) return;
    const slide = activeConfig.slides[activeIndex];
    if ((slide.type || 'story') !== 'question') return;
    const key = slide.id || String(activeIndex);
    const chosen = selectedAnswers[key];
    if (chosen === undefined || chosen === null || String(chosen) === '') return;

    if (String(chosen) === String(slide.correctAnswer)) {
      correctlyAnswered.add(key);
      if (activeIndex < activeConfig.slides.length - 1) {
        furthestUnlockedIndex = Math.max(furthestUnlockedIndex, activeIndex + 1);
      }
      setFeedback(slide.correctFeedback || 'Correct. You have unlocked the next page.', 'correct');
      renderAnswerOptions(slide, key);
      updateNavigation();
    } else {
      setFeedback(slide.incorrectFeedback || 'Not quite. Have another look and try again.', 'error');
      updateNavigation();
    }
  }

  function finishSlideshow() {
    elements.slide.classList.remove('slide-enter-next', 'slide-enter-previous');
    window.showChristmasScreen?.('welcome');
    window.demographicResult = null;
    profile = null;
    activeConfig = null;
    configPromise = null;
    activeIndex = 0;
    furthestUnlockedIndex = 0;
    selectedAnswers = {};
    correctlyAnswered = new Set();
    configNotice = '';
  }

  function renderLoadError(error) {
    activeConfig = {
      storyTitle: 'A CHRISTMAS MOMENT',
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
    elements.previous.disabled = true;
    elements.check.disabled = true;
    elements.next.disabled = true;
    window.dispatchEvent(new CustomEvent('christmas-slideshow-opened'));
    window.showChristmasScreen?.('slideshow');
    elements.storyTitle.textContent = 'A CHRISTMAS MOMENT';
    elements.title.textContent = 'Preparing your story…';
    elements.text.textContent = 'Gathering a little festive magic.';
    elements.dots.replaceChildren();
    elements.counter.textContent = '…';
    setFeedback('');

    try {
      activeConfig = await (configPromise || loadScenarioConfig(profile));
      activeIndex = 0;
      furthestUnlockedIndex = 0;
      selectedAnswers = {};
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
  elements.previous.addEventListener('click', goBack);
  elements.next.addEventListener('click', goForward);
  elements.check.addEventListener('click', checkAnswer);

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
