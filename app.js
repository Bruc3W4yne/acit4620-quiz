/* ============================================================
   ACIT4620 Quiz App
   ============================================================ */

(function () {
  'use strict';

  // ---- State ----
  const state = {
    allQuestions: [],
    quizQuestions: [],
    currentIndex: 0,
    answers: {},       // questionId -> [selected indices]
    results: {},       // questionId -> boolean
    mode: 'all',
    selectedModules: [],
    timerSeconds: 0,
    timerInterval: null,
    history: loadJSON('acit4620_history') || {},
    customQuestions: loadJSON('acit4620_custom') || [],
    confidence: loadJSON('acit4620_confidence') || {},  // questionId -> "knew"|"guessed"
    // Flashcard state
    fcCards: [],
    fcIndex: 0,
    // Walkthrough state
    wtCurrent: null,
    wtStepIndex: 0,
    // Study guide state
    sgCurrent: null,
    sgSectionIndex: 0,
    // Session & streak
    sessions: loadJSON('acit4620_sessions') || [],
    streak: loadJSON('acit4620_streak') || { currentStreak: 0, longestStreak: 0, lastStudyDate: null },
    _sessionStart: null, _sessionAnswered: 0, _sessionCorrect: 0,
    // Mistake journal
    mistakes: loadJSON('acit4620_mistakes') || {},
    // Explain-It-Back
    eibCards: [], eibIndex: 0,
    // Custom flashcards (imported)
    customFlashcards: loadJSON('acit4620_custom_fc') || []
  };

  // ---- Helpers ----
  function $(sel) { return document.querySelector(sel); }
  function $$(sel) { return document.querySelectorAll(sel); }
  function loadJSON(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }
  function saveJSON(key, val) { localStorage.setItem(key, JSON.stringify(val)); }

  function shuffle(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function showScreen(id) {
    $$('.screen').forEach(s => s.classList.remove('active'));
    $(`#${id}`).classList.add('active');
    window.scrollTo(0, 0);
  }

  // ---- SM-2 Spaced Repetition ----
  function ensureHistoryFields(qid) {
    if (!state.history[qid]) {
      state.history[qid] = { correct: 0, wrong: 0, attempts: 0, easeFactor: 2.5, interval: 1, nextReview: null };
    }
    const h = state.history[qid];
    if (h.easeFactor === undefined) h.easeFactor = 2.5;
    if (h.interval === undefined) h.interval = 1;
    if (h.nextReview === undefined) h.nextReview = null;
  }

  function calculateSM2(qid, quality) {
    // quality: 0-5 (SM-2 scale)
    ensureHistoryFields(qid);
    const h = state.history[qid];

    if (quality < 3) {
      // Failed: reset interval
      h.interval = 1;
    } else {
      // Passed: SM-2 interval progression
      if (h.attempts <= 1) h.interval = 1;       // first review: 1 day
      else if (h.interval <= 1) h.interval = 6;  // second review: 6 days
      else h.interval = Math.round(h.interval * h.easeFactor); // subsequent: multiply by EF
    }

    // Update ease factor
    h.easeFactor = h.easeFactor + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02));
    if (h.easeFactor < 1.3) h.easeFactor = 1.3;

    // Set next review date
    const next = new Date();
    next.setDate(next.getDate() + h.interval);
    h.nextReview = next.toISOString();

    saveJSON('acit4620_history', state.history);
  }

  // ---- Init ----
  function init() {
    state.allQuestions = [...BASE_QUESTIONS, ...state.customQuestions];
    buildHome();
    bindEvents();
  }

  // ---- HOME ----
  function buildHome() {
    endSession();
    startSession();

    // Verify streak is current
    const today = getTodayStr();
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = yesterday.toISOString().slice(0, 10);
    if (state.streak.lastStudyDate && state.streak.lastStudyDate !== today && state.streak.lastStudyDate !== yesterdayStr) {
      state.streak.currentStreak = 0;
      saveJSON('acit4620_streak', state.streak);
    }

    // Stats
    const total = state.allQuestions.length;
    const attempted = Object.keys(state.history).length;
    const correct = Object.values(state.history).filter(h => h.correct > h.wrong).length;
    const modules = [...new Set(state.allQuestions.map(q => q.module))];

    // Count due for review
    const now = new Date().toISOString();
    const dueCount = state.allQuestions.filter(q => {
      const h = state.history[q.id];
      return !h || !h.nextReview || h.nextReview <= now;
    }).length;

    $('#stats-bar').innerHTML = `
      <div class="stat-card"><div class="stat-value">${total}</div><div class="stat-label">Questions</div></div>
      <div class="stat-card"><div class="stat-value">${attempted}</div><div class="stat-label">Attempted</div></div>
      <div class="stat-card"><div class="stat-value">${attempted ? Math.round(correct / attempted * 100) : 0}%</div><div class="stat-label">Mastery</div></div>
      <div class="stat-card"><div class="stat-value">${dueCount}</div><div class="stat-label">Due Review</div></div>
      <div class="stat-card streak-card"><div class="stat-value">${state.streak.currentStreak}</div><div class="stat-label">Day Streak</div></div>
    `;

    // Module checkboxes
    $('#module-checkboxes').innerHTML = modules.sort((a, b) => a - b).map(m => {
      const count = state.allQuestions.filter(q => q.module === m).length;
      return `<label><input type="checkbox" value="${m}" checked> M${m}: ${MODULE_NAMES[m]} (${count})</label>`;
    }).join('');

    // Per-module mastery
    const masteryEl = $('#module-mastery');
    const moduleMasteryItems = modules.sort((a, b) => a - b).map(m => {
      const mQuestions = state.allQuestions.filter(q => q.module === m);
      const mAttempted = mQuestions.filter(q => state.history[q.id] && state.history[q.id].attempts > 0);
      const mCorrect = mAttempted.filter(q => state.history[q.id].correct > state.history[q.id].wrong);
      const pct = mAttempted.length > 0 ? Math.round(mCorrect.length / mAttempted.length * 100) : 0;
      const color = pct >= 70 ? 'var(--success)' : pct >= 50 ? 'var(--warning)' : 'var(--error)';
      return `<div class="mastery-item">
        <div class="mastery-item-label">M${m}: ${MODULE_NAMES[m]}</div>
        <div class="mastery-item-pct" style="color:${color}">${pct}%</div>
        <div class="mastery-bar-track"><div class="mastery-bar-fill" style="width:${pct}%;background:${color}"></div></div>
        <div class="mastery-item-detail">${mCorrect.length}/${mAttempted.length} correct &middot; ${mQuestions.length} total</div>
      </div>`;
    }).join('');
    masteryEl.innerHTML = `<div class="mastery-grid">${moduleMasteryItems}</div>`;

    // Predictor card
    $('#predictor-card').innerHTML = buildPredictorContent();

    // Battle plan
    buildBattlePlan();

    // Study Next button
    const studyNext = computeStudyNext();
    const snBtn = $('#btn-study-next');
    snBtn.innerHTML = `<span class="study-next-label">Study Next</span><span class="study-next-action">${studyNext.label}</span>`;
    state._studyNextAction = studyNext.action;

    $('#q-count').textContent = total;
    $('#m-count').textContent = modules.length;
  }

  // ---- STUDY NEXT ----
  function getModuleMastery(m) {
    const mQuestions = state.allQuestions.filter(q => q.module === m);
    const mAttempted = mQuestions.filter(q => state.history[q.id] && state.history[q.id].attempts > 0);
    const mCorrect = mAttempted.filter(q => state.history[q.id].correct > state.history[q.id].wrong);
    return { pct: mAttempted.length > 0 ? Math.round(mCorrect.length / mAttempted.length * 100) : 0, attempted: mAttempted.length, total: mQuestions.length };
  }

  function computeStudyNext() {
    const readGuides = loadJSON('acit4620_read_guides') || [];
    const modules = [...new Set(state.allQuestions.map(q => q.module))].sort((a, b) => a - b);

    // Find weakest module (< 60% mastery)
    let weakest = null;
    let weakestPct = 100;
    modules.forEach(m => {
      const { pct, attempted } = getModuleMastery(m);
      if (pct < weakestPct) {
        weakestPct = pct;
        weakest = m;
      }
    });

    // Priority 1: Unread study guide in weakest module (< 60%)
    if (weakestPct < 60 && typeof STUDY_GUIDES !== 'undefined') {
      const unread = STUDY_GUIDES.find(sg => sg.module === weakest && !readGuides.includes(sg.id));
      if (unread) {
        return {
          label: `Read: ${unread.title}`,
          action: () => startStudyGuide(unread.id)
        };
      }
    }

    // Priority 2: Spaced review due (>= 3 questions)
    const now = new Date().toISOString();
    const dueQuestions = state.allQuestions.filter(q => {
      const h = state.history[q.id];
      return h && h.nextReview && h.nextReview <= now;
    });
    if (dueQuestions.length >= 3) {
      return {
        label: `Spaced Review (${dueQuestions.length} due)`,
        action: () => {
          dueQuestions.sort((a, b) => {
            const easeA = state.history[a.id] ? state.history[a.id].easeFactor : 2.5;
            const easeB = state.history[b.id] ? state.history[b.id].easeFactor : 2.5;
            return easeA - easeB;
          });
          state.quizQuestions = dueQuestions.slice(0, 20);
          state.currentIndex = 0;
          state.answers = {};
          state.results = {};
          state.mode = 'spaced';
          state.timerSeconds = 0;
          $('#quiz-timer').classList.add('hidden');
          showScreen('quiz-screen');
          $('#btn-formulas').classList.remove('hidden');
          renderQuestion();
        }
      };
    }

    // Priority 3: Weakest module quiz (< 60% mastery, has attempts)
    if (weakestPct < 60 && getModuleMastery(weakest).attempted > 0) {
      return {
        label: `Quiz: M${weakest} ${MODULE_NAMES[weakest]} (${weakestPct}%)`,
        action: () => {
          const pool = shuffle(state.allQuestions.filter(q => q.module === weakest)).slice(0, 20);
          state.quizQuestions = pool;
          state.currentIndex = 0;
          state.answers = {};
          state.results = {};
          state.mode = 'all';
          state.timerSeconds = 0;
          $('#quiz-timer').classList.add('hidden');
          showScreen('quiz-screen');
          $('#btn-formulas').classList.remove('hidden');
          renderQuestion();
        }
      };
    }

    // Priority 4: Fallback — general review
    return {
      label: 'Start a Quiz — You\'re doing great!',
      action: () => startQuiz()
    };
  }

  // ---- EVENTS ----
  function bindEvents() {
    // Mode selection
    $$('.mode-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        $$('.mode-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        state.mode = btn.dataset.mode;
        if (state.mode === 'module') {
          $('#module-filter').classList.remove('hidden');
        } else {
          $('#module-filter').classList.add('hidden');
        }
      });
    });

    // Study Next
    $('#btn-study-next').addEventListener('click', () => {
      if (state._studyNextAction) state._studyNextAction();
    });

    // Start quiz
    $('#start-quiz').addEventListener('click', startQuiz);

    // Quiz nav
    $('#btn-prev').addEventListener('click', () => navigateQuestion(-1));
    $('#btn-check').addEventListener('click', checkAnswer);
    $('#btn-next').addEventListener('click', () => navigateQuestion(1));
    $('#btn-finish').addEventListener('click', finishQuiz);

    // Confidence buttons
    $$('.btn-conf').forEach(btn => {
      btn.addEventListener('click', () => recordConfidence(btn.dataset.conf));
    });

    // Formula floating button
    $('#btn-formulas').addEventListener('click', showFormulas);
    $('#close-formula').addEventListener('click', () => $('#formula-modal').classList.add('hidden'));
    $('#formula-search').addEventListener('input', (e) => filterFormulas(e.target.value));

    // Results
    $('#btn-review').addEventListener('click', showReview);
    $('#btn-generate-prompt').addEventListener('click', generatePrompt);
    $('#btn-home').addEventListener('click', () => { showScreen('home-screen'); buildHome(); });
    $('#btn-retry').addEventListener('click', startQuiz);
    $('#btn-retry-missed').addEventListener('click', retryMissed);

    // Import/Export
    $('#open-import').addEventListener('click', () => $('#import-modal').classList.remove('hidden'));
    $('#close-import').addEventListener('click', () => $('#import-modal').classList.add('hidden'));
    $('#cancel-import').addEventListener('click', () => $('#import-modal').classList.add('hidden'));
    $('#do-import').addEventListener('click', importQuestions);
    $('#export-questions').addEventListener('click', exportQuestions);
    $('#copy-prompt').addEventListener('click', copyPrompt);
    $('#reset-progress').addEventListener('click', () => {
      if (confirm('Reset all progress? This cannot be undone.')) {
        state.history = {};
        state.confidence = {};
        state.mistakes = {};
        state.sessions = [];
        state.streak = { currentStreak: 0, longestStreak: 0, lastStudyDate: null };
        saveJSON('acit4620_history', {});
        saveJSON('acit4620_confidence', {});
        saveJSON('acit4620_read_guides', []);
        saveJSON('acit4620_mistakes', {});
        saveJSON('acit4620_sessions', []);
        saveJSON('acit4620_streak', state.streak);
        state.customFlashcards = [];
        saveJSON('acit4620_custom_fc', []);
        buildHome();
      }
    });

    // Flashcard events
    $('#start-flashcards').addEventListener('click', startFlashcards);
    $('#fc-flip').addEventListener('click', flipCard);
    $('#fc-next').addEventListener('click', nextFlashcard);
    $('#fc-home').addEventListener('click', () => { showScreen('home-screen'); buildHome(); });
    $('#flashcard').addEventListener('click', flipCard);
    $$('[data-grade]').forEach(btn => {
      btn.addEventListener('click', () => gradeFlashcard(parseInt(btn.dataset.grade)));
    });

    // Walkthrough events
    $('#start-math').addEventListener('click', showWalkthroughList);
    $('#wt-list-home').addEventListener('click', () => { showScreen('home-screen'); buildHome(); });
    $('#wt-reveal').addEventListener('click', revealNextStep);
    $('#wt-back').addEventListener('click', showWalkthroughList);
    $('#wt-home').addEventListener('click', () => { showScreen('home-screen'); buildHome(); });

    // Hand In button
    $('#btn-handin').addEventListener('click', handInQuiz);

    // Recap events
    $('#start-recap').addEventListener('click', showRecap);
    $('#recap-home').addEventListener('click', () => { showScreen('home-screen'); buildHome(); });

    // Study guide events
    $('#start-study-guide').addEventListener('click', showStudyGuideList);
    $('#sg-list-home').addEventListener('click', () => { showScreen('home-screen'); buildHome(); });
    $('#sg-back').addEventListener('click', showStudyGuideList);
    $('#sg-reveal').addEventListener('click', revealNextSGSection);
    $('#sg-test').addEventListener('click', startSGMiniQuiz);
    $('#sg-home').addEventListener('click', () => { showScreen('home-screen'); buildHome(); });

    // Mistake Journal events
    $('#start-mistakes').addEventListener('click', showMistakeJournal);
    $('#mistake-home').addEventListener('click', () => { showScreen('home-screen'); buildHome(); });
    $('#btn-drill-mistakes').addEventListener('click', drillMistakes);
    $$('.btn-mistake-tag').forEach(btn => {
      btn.addEventListener('click', () => recordMistakeTag(btn.dataset.mtag));
    });

    // Explain-It-Back events
    $('#start-eib').addEventListener('click', startExplainItBack);
    $('#eib-exit').addEventListener('click', () => { showScreen('home-screen'); buildHome(); });
    $('#eib-reveal-btn').addEventListener('click', revealEIBAnswer);
    $('#eib-next-btn').addEventListener('click', nextEIB);
    $('#eib-textarea').addEventListener('input', () => {
      $('#eib-reveal-btn').disabled = !$('#eib-textarea').value.trim();
    });
    $$('.btn-eib-grade').forEach(btn => {
      btn.addEventListener('click', () => gradeEIB(parseInt(btn.dataset.eibGrade)));
    });

    // Share Results
    $('#btn-share').addEventListener('click', shareResults);

    // Fill Content Gaps
    $('#start-gap-fill').addEventListener('click', showGapPrompt);
    $('#close-gap').addEventListener('click', () => $('#gap-modal').classList.add('hidden'));
    $('#copy-gap').addEventListener('click', copyGapPrompt);
  }

  // ---- START QUIZ ----
  function startQuiz() {
    let pool = [...state.allQuestions];

    // Filter by mode
    if (state.mode === 'module') {
      const checked = [...$$('#module-checkboxes input:checked')].map(i => parseInt(i.value));
      state.selectedModules = checked;
      pool = pool.filter(q => checked.includes(q.module));
    } else if (state.mode === 'weak') {
      pool = pool.filter(q => {
        const h = state.history[q.id];
        return !h || h.wrong >= h.correct;
      });
      if (pool.length < 5) {
        pool = [...state.allQuestions]; // fallback if not enough weak questions
      }
    } else if (state.mode === 'exam') {
      pool = buildExamPool();
      // Override settings for exam simulation
      state.quizQuestions = pool;
      state.currentIndex = 0;
      state.answers = {};
      state.results = {};
      state.timerSeconds = 180 * 60; // 3 hours
      $('#quiz-timer').classList.remove('hidden');
      startTimer();
      showScreen('quiz-screen');
      $('#btn-formulas').classList.remove('hidden');
      renderQuestion();
      return;
    } else if (state.mode === 'spaced') {
      const now = new Date().toISOString();
      pool = pool.filter(q => {
        const h = state.history[q.id];
        return !h || !h.nextReview || h.nextReview <= now;
      });
      // Sort by oldest/lowest ease first
      pool.sort((a, b) => {
        const ha = state.history[a.id];
        const hb = state.history[b.id];
        const easeA = ha ? ha.easeFactor : 2.5;
        const easeB = hb ? hb.easeFactor : 2.5;
        return easeA - easeB;
      });
      if (pool.length === 0) {
        alert('No questions are due for review right now. Great job!');
        return;
      }
    }

    // Shuffle
    if ($('#shuffle-toggle').checked && state.mode !== 'spaced') pool = shuffle(pool);

    // Limit
    const limit = parseInt($('#num-questions').value);
    if (limit > 0 && limit < pool.length) pool = pool.slice(0, limit);

    if (pool.length === 0) {
      alert('No questions match your criteria. Try different settings.');
      return;
    }

    // Set state
    state.quizQuestions = pool;
    state.currentIndex = 0;
    state.answers = {};
    state.results = {};

    // Timer
    const timerMin = parseInt($('#timer-select').value);
    if (timerMin > 0) {
      state.timerSeconds = timerMin * 60;
      $('#quiz-timer').classList.remove('hidden');
      startTimer();
    } else {
      state.timerSeconds = 0;
      $('#quiz-timer').classList.add('hidden');
    }

    showScreen('quiz-screen');
    $('#btn-formulas').classList.remove('hidden');
    renderQuestion();
  }

  // ---- BUILD EXAM POOL ----
  function buildExamPool() {
    const all = [...state.allQuestions];
    const tf = shuffle(all.filter(q => q.type === 'truefalse')).slice(0, 5);
    const single = shuffle(all.filter(q => q.type === 'single')).slice(0, 30);
    const multi = shuffle(all.filter(q => q.type === 'multi')).slice(0, 5);
    return [...tf, ...single, ...multi];
  }

  // ---- TIMER ----
  function startTimer() {
    clearInterval(state.timerInterval);
    updateTimerDisplay();
    state.timerInterval = setInterval(() => {
      state.timerSeconds--;
      updateTimerDisplay();
      if (state.timerSeconds <= 0) {
        clearInterval(state.timerInterval);
        alert('Time is up!');
        finishQuiz();
      }
    }, 1000);
  }

  function updateTimerDisplay() {
    const h = Math.floor(state.timerSeconds / 3600);
    const m = Math.floor((state.timerSeconds % 3600) / 60);
    const s = state.timerSeconds % 60;
    const el = $('#quiz-timer');
    if (h > 0) {
      el.textContent = `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    } else {
      el.textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }
    el.classList.toggle('danger', state.timerSeconds < 60);
  }

  // ---- RENDER QUESTION ----
  function renderQuestion() {
    const q = state.quizQuestions[state.currentIndex];
    const total = state.quizQuestions.length;
    const idx = state.currentIndex;
    const answered = state.results[q.id] !== undefined;

    // Section header for exam mode
    const sectionEl = $('#section-header');
    if (state.mode === 'exam') {
      let sectionLabel = '';
      if (idx < 5) sectionLabel = 'Section 1: True/False';
      else if (idx < 35) sectionLabel = 'Section 2: Single Choice';
      else sectionLabel = 'Section 3: Multiple Choice';

      // Show section header at boundaries
      const prevIdx = idx - 1;
      const showHeader = idx === 0 || (prevIdx < 5 && idx >= 5) || (prevIdx < 35 && idx >= 35);
      if (showHeader || sectionEl.textContent !== sectionLabel) {
        sectionEl.textContent = sectionLabel;
        sectionEl.classList.remove('hidden');
      }
    } else {
      sectionEl.classList.add('hidden');
    }

    // Progress
    $('#q-progress').textContent = `${idx + 1} / ${total}`;
    $('#progress-fill').style.width = `${((idx + 1) / total) * 100}%`;

    // Score
    const score = Object.values(state.results).filter(Boolean).length;
    $('#quiz-score').textContent = `Score: ${score}`;

    // Tags
    $('#tag-module').textContent = `M${q.module}: ${MODULE_NAMES[q.module]}`;
    const typeLabels = { single: 'Single Answer', multi: 'Multiple Answers', truefalse: 'True / False' };
    $('#tag-type').textContent = typeLabels[q.type] || q.type;
    const sourceLabels = { exam2023: 'Exam 2023', sample: 'Sample', generated: 'Generated' };
    $('#tag-source').textContent = sourceLabels[q.source] || q.source;

    // Question text
    $('#question-text').textContent = q.question;
    const hint = q.type === 'multi' ? 'Select one or more answers' : 'Select one answer';
    $('#question-hint').textContent = hint;

    // Options
    const prev = state.answers[q.id] || [];
    $('#options-list').innerHTML = q.options.map((opt, i) => {
      const selected = prev.includes(i) ? 'selected' : '';
      const multiClass = q.type === 'multi' ? 'multi' : '';
      let stateClass = '';
      if (answered) {
        if (q.correct.includes(i)) stateClass = 'correct';
        else if (prev.includes(i)) stateClass = 'incorrect';
        stateClass += ' disabled';
      }
      const letter = String.fromCharCode(65 + i);
      return `<div class="option ${multiClass} ${selected} ${stateClass}" data-index="${i}">
        <div class="option-marker">${selected && !answered ? '\u2713' : letter}</div>
        <div>${opt}</div>
      </div>`;
    }).join('');

    // Bind option clicks
    if (!answered) {
      $$('.option').forEach(el => {
        el.addEventListener('click', () => selectOption(el, q));
      });
    }

    // Nav buttons
    $('#btn-prev').disabled = idx === 0;
    if (answered) {
      $('#btn-check').classList.add('hidden');
      if (idx < total - 1) {
        $('#btn-next').classList.remove('hidden');
        $('#btn-finish').classList.add('hidden');
      } else {
        $('#btn-next').classList.add('hidden');
        $('#btn-finish').classList.remove('hidden');
      }
      // Show explanation
      const isCorrect = state.results[q.id];
      $('#explanation-box').classList.remove('hidden');
      $('#explanation-icon').textContent = isCorrect ? '\u2705' : '\u274C';
      $('#explanation-text').textContent = q.explanation;

      // Hide confidence/mistake prompts
      if (state.confidence[q.id]) {
        $('#confidence-prompt').classList.add('hidden');
      }
      $('#mistake-tag-prompt').classList.add('hidden');
    } else {
      $('#btn-check').classList.remove('hidden');
      $('#btn-next').classList.add('hidden');
      $('#btn-finish').classList.add('hidden');
      $('#explanation-box').classList.add('hidden');
      $('#confidence-prompt').classList.add('hidden');
      $('#mistake-tag-prompt').classList.add('hidden');
    }
  }

  function selectOption(el, q) {
    const i = parseInt(el.dataset.index);
    let selected = state.answers[q.id] || [];

    if (q.type === 'multi') {
      if (selected.includes(i)) selected = selected.filter(x => x !== i);
      else selected.push(i);
    } else {
      selected = [i];
    }
    state.answers[q.id] = selected;
    renderQuestion();
  }

  // ---- CHECK ANSWER ----
  function checkAnswer() {
    const q = state.quizQuestions[state.currentIndex];
    const selected = state.answers[q.id] || [];
    if (selected.length === 0) {
      alert('Please select an answer.');
      return;
    }

    const isCorrect = arraysEqual(selected.sort(), [...q.correct].sort());
    state.results[q.id] = isCorrect;

    // Update history
    ensureHistoryFields(q.id);
    state.history[q.id].attempts++;
    if (isCorrect) state.history[q.id].correct++;
    else state.history[q.id].wrong++;
    saveJSON('acit4620_history', state.history);

    // Session tracking
    state._sessionAnswered++;
    if (isCorrect) state._sessionCorrect++;

    renderQuestion();

    if (isCorrect) {
      updateMistakeOnCorrect(q.id);
      // Show confidence prompt for correct answers
      if (!state.confidence[q.id]) {
        $('#confidence-prompt').classList.remove('hidden');
      }
    } else {
      // Show mistake tag prompt for wrong answers
      $('#mistake-tag-prompt').classList.remove('hidden');
    }
  }

  // ---- CONFIDENCE TAGGING ----
  function recordConfidence(conf) {
    const q = state.quizQuestions[state.currentIndex];
    state.confidence[q.id] = conf;
    saveJSON('acit4620_confidence', state.confidence);

    // Calculate SM-2 quality based on correctness + confidence
    const isCorrect = state.results[q.id];
    let quality;
    if (!isCorrect) {
      quality = 1; // wrong
    } else if (conf === 'guessed') {
      quality = 3; // correct but guessed
    } else {
      quality = 5; // correct and knew it
    }
    calculateSM2(q.id, quality);

    // Hide prompt
    $('#confidence-prompt').classList.add('hidden');
  }

  function arraysEqual(a, b) {
    if (a.length !== b.length) return false;
    return a.every((v, i) => v === b[i]);
  }

  function navigateQuestion(dir) {
    state.currentIndex += dir;
    renderQuestion();
    window.scrollTo(0, 0);
  }

  // ---- FINISH QUIZ ----
  function finishQuiz() {
    clearInterval(state.timerInterval);
    $('#btn-formulas').classList.add('hidden');

    // Auto-check unanswered questions
    state.quizQuestions.forEach(q => {
      if (state.results[q.id] === undefined) {
        state.results[q.id] = false; // unanswered = wrong
        // Apply SM-2 for unanswered
        ensureHistoryFields(q.id);
        state.history[q.id].attempts++;
        state.history[q.id].wrong++;
        calculateSM2(q.id, 0);
      }
    });
    saveJSON('acit4620_history', state.history);

    const total = state.quizQuestions.length;
    const correct = Object.values(state.results).filter(Boolean).length;
    const pct = Math.round((correct / total) * 100);

    // Score circle
    $('#score-text').textContent = `${pct}%`;
    const circumference = 2 * Math.PI * 54;
    const offset = circumference - (pct / 100) * circumference;
    const ring = $('#score-ring');
    ring.style.stroke = pct >= 70 ? 'var(--success)' : pct >= 50 ? 'var(--warning)' : 'var(--error)';
    setTimeout(() => { ring.style.strokeDashoffset = offset; }, 100);
    $('#score-detail').textContent = `${correct} / ${total} correct`;

    // Module breakdown
    const byModule = {};
    state.quizQuestions.forEach(q => {
      if (!byModule[q.module]) byModule[q.module] = { total: 0, correct: 0 };
      byModule[q.module].total++;
      if (state.results[q.id]) byModule[q.module].correct++;
    });

    $('#module-breakdown').innerHTML = Object.entries(byModule)
      .sort((a, b) => parseInt(a[0]) - parseInt(b[0]))
      .map(([m, d]) => {
        const p = Math.round((d.correct / d.total) * 100);
        const color = p >= 70 ? 'var(--success)' : p >= 50 ? 'var(--warning)' : 'var(--error)';
        return `<div class="mb-row">
          <div class="mb-label">M${m}: ${MODULE_NAMES[m]}<br><span>${d.correct}/${d.total}</span></div>
          <div class="mb-bar-wrap"><div class="mb-bar" style="width:${p}%;background:${color}"></div></div>
          <div class="mb-score" style="color:${color}">${p}%</div>
        </div>`;
      }).join('');

    // Retry Missed button
    const missed = state.quizQuestions.filter(q => !state.results[q.id]);
    const retryBtn = $('#btn-retry-missed');
    if (missed.length > 0) {
      retryBtn.textContent = `Retry Missed (${missed.length})`;
      retryBtn.classList.remove('hidden');
    } else {
      retryBtn.classList.add('hidden');
    }

    // Reset review/prompt sections
    $('#review-section').classList.add('hidden');
    $('#prompt-section').classList.add('hidden');
    ring.style.strokeDashoffset = circumference; // reset for animation

    showScreen('results-screen');
    setTimeout(() => { ring.style.strokeDashoffset = offset; }, 50);
  }

  function retryMissed() {
    const missed = state.quizQuestions.filter(q => !state.results[q.id]);
    if (missed.length === 0) return;
    state.quizQuestions = shuffle(missed);
    state.currentIndex = 0;
    state.answers = {};
    state.results = {};
    state.mode = 'all';
    state.timerSeconds = 0;
    $('#quiz-timer').classList.add('hidden');
    showScreen('quiz-screen');
    $('#btn-formulas').classList.remove('hidden');
    renderQuestion();
  }

  // ---- REVIEW ----
  function showReview() {
    const section = $('#review-section');
    section.classList.toggle('hidden');
    if (section.classList.contains('hidden')) return;

    section.innerHTML = state.quizQuestions.map(q => {
      const selected = state.answers[q.id] || [];
      const isCorrect = state.results[q.id];
      const correctLetters = q.correct.map(i => `${String.fromCharCode(65 + i)}) ${q.options[i]}`).join(', ');
      const selectedLetters = selected.map(i => `${String.fromCharCode(65 + i)}) ${q.options[i]}`).join(', ');

      return `<div class="review-item ${isCorrect ? 'review-correct' : 'review-incorrect'}">
        <div class="ri-question">${q.question}</div>
        <div class="ri-answer ${isCorrect ? 'ri-correct' : 'ri-wrong'}">Your answer: ${selectedLetters || 'No answer'}</div>
        ${!isCorrect ? `<div class="ri-answer ri-correct">Correct: ${correctLetters}</div>` : ''}
        <div class="ri-explanation">${q.explanation}</div>
      </div>`;
    }).join('');
  }

  // ---- CLAUDE PROMPT GENERATOR ----
  function generatePrompt() {
    const section = $('#prompt-section');
    section.classList.toggle('hidden');
    if (section.classList.contains('hidden')) return;

    const total = state.quizQuestions.length;
    const correct = Object.values(state.results).filter(Boolean).length;
    const pct = Math.round((correct / total) * 100);

    // Module breakdown
    const byModule = {};
    const wrongTopics = [];
    const guessedTopics = [];

    state.quizQuestions.forEach(q => {
      if (!byModule[q.module]) byModule[q.module] = { name: MODULE_NAMES[q.module], total: 0, correct: 0 };
      byModule[q.module].total++;
      if (state.results[q.id]) {
        byModule[q.module].correct++;
        // Check if this was a lucky guess
        if (state.confidence[q.id] === 'guessed') {
          guessedTopics.push(`- ${q.question.substring(0, 80)}... (Module ${q.module}: ${MODULE_NAMES[q.module]})`);
        }
      } else {
        wrongTopics.push(`- ${q.question.substring(0, 80)}... (Module ${q.module}: ${MODULE_NAMES[q.module]})`);
      }
    });

    const modLines = Object.entries(byModule)
      .sort((a, b) => parseInt(a[0]) - parseInt(b[0]))
      .map(([m, d]) => {
        const p = Math.round((d.correct / d.total) * 100);
        const status = p >= 70 ? 'Strong' : p >= 50 ? 'OK' : 'Needs work';
        return `- Module ${m} (${d.name}): ${d.correct}/${d.total} (${p}%) - ${status}`;
      }).join('\n');

    const weakModules = Object.entries(byModule)
      .filter(([, d]) => (d.correct / d.total) < 0.7)
      .map(([m, d]) => `Module ${m}: ${d.name}`)
      .join(', ');

    let guessedSection = '';
    if (guessedTopics.length > 0) {
      guessedSection = `\n**Topics I guessed correctly on (${guessedTopics.length} questions — these need reinforcement):**\n${guessedTopics.slice(0, 10).join('\n')}${guessedTopics.length > 10 ? '\n... and more' : ''}\n`;
    }

    const prompt = `I just took a practice quiz for my ACIT4620 Computational Intelligence course. Here are my results:

**Overall Score**: ${pct}% (${correct}/${total})

**Performance by Module:**
${modLines}

**Topics I got wrong (${wrongTopics.length} questions):**
${wrongTopics.slice(0, 15).join('\n')}${wrongTopics.length > 15 ? '\n... and more' : ''}
${guessedSection}
**Weak areas to focus on:** ${weakModules || 'None - great job!'}

Please generate 20 new multiple-choice questions for my ACIT4620 quiz. The course covers: AI/CI fundamentals, Neural Networks, Deep Learning, Fuzzy Sets/Logic/Systems, Hybrid CI (ANFIS, neuro-evolution), Complex Networks, and Future of AI.

Focus primarily on my weak areas listed above, but include a few questions from stronger areas too.${guessedTopics.length > 0 ? ' Pay special attention to topics I guessed on — I need reinforcement there.' : ''}

IMPORTANT: Output ONLY a valid JSON array with this exact format (no markdown, no explanation, just the JSON):

[
  {
    "id": "custom_001",
    "module": 1,
    "topic": "Neural Networks",
    "type": "single",
    "question": "Your question here?",
    "options": ["Option A", "Option B", "Option C", "Option D"],
    "correct": [0],
    "explanation": "Brief explanation of the correct answer.",
    "source": "generated"
  }
]

Rules for generating questions:
- "type" can be "single" (one correct answer), "multi" (multiple correct answers), or "truefalse" (True/False with 2 options)
- "correct" is an array of 0-based indices of the correct option(s)
- "module" should be 0-6 matching: 0=AI/CI Overview, 1=Neural Networks, 2=Deep Learning, 3=Fuzzy Systems, 4=Hybrid CI, 5=Complex Networks, 6=Future of AI
- Include clear explanations for each answer
- Make questions exam-level difficulty
- Use unique ids starting from "custom_${Date.now()}_001"`;

    $('#claude-prompt').value = prompt;
  }

  function copyPrompt() {
    const ta = $('#claude-prompt');
    ta.select();
    navigator.clipboard.writeText(ta.value).then(() => {
      const btn = $('#copy-prompt');
      btn.textContent = 'Copied!';
      setTimeout(() => { btn.textContent = 'Copy to Clipboard'; }, 2000);
    });
  }

  // ---- IMPORT / EXPORT ----
  function importQuestions() {
    const raw = $('#import-json').value.trim();
    const status = $('#import-status');
    try {
      const data = JSON.parse(raw);

      // Handle combined format: {questions: [...], flashcards: [...]}
      if (!Array.isArray(data) && typeof data === 'object') {
        const msg = [];
        if (data.questions && Array.isArray(data.questions)) {
          msg.push(`${importQuestionArray(data.questions)} questions`);
        }
        if (data.flashcards && Array.isArray(data.flashcards)) {
          msg.push(`${importFlashcardArray(data.flashcards)} flashcards`);
        }
        if (msg.length === 0) throw new Error('No "questions" or "flashcards" key found');
        status.textContent = `Imported: ${msg.join(' + ')}!`;
        status.className = 'import-status success';
        buildHome();
        return;
      }

      if (!Array.isArray(data)) throw new Error('Must be a JSON array or {questions:[], flashcards:[]}');

      // Auto-detect: flashcard (has answer, no options) vs question
      if (data.length > 0 && data[0].answer && !data[0].options) {
        const count = importFlashcardArray(data);
        status.textContent = `Imported ${count} flashcards!`;
        status.className = 'import-status success';
      } else {
        const count = importQuestionArray(data);
        status.textContent = `Imported ${count} questions!`;
        status.className = 'import-status success';
      }
      buildHome();
    } catch (e) {
      status.textContent = `Error: ${e.message}`;
      status.className = 'import-status error';
    }
  }

  function importQuestionArray(data) {
    let count = 0;
    const existingIds = new Set(state.allQuestions.map(q => q.id));
    data.forEach(q => {
      if (q.id && q.question && q.options && q.correct && !existingIds.has(q.id)) {
        q.module = q.module || 0;
        q.type = q.type || 'single';
        q.explanation = q.explanation || '';
        q.source = q.source || 'imported';
        state.customQuestions.push(q);
        state.allQuestions.push(q);
        existingIds.add(q.id);
        count++;
      }
    });
    saveJSON('acit4620_custom', state.customQuestions);
    return count;
  }

  function importFlashcardArray(data) {
    let count = 0;
    const allFC = typeof FLASHCARDS !== 'undefined' ? FLASHCARDS : [];
    const existingIds = new Set([...allFC, ...state.customFlashcards].map(fc => fc.id));
    data.forEach(fc => {
      if (fc.id && fc.question && fc.answer && !existingIds.has(fc.id)) {
        fc.module = fc.module || 0;
        fc.topic = fc.topic || '';
        fc.keywords = fc.keywords || [];
        fc.source = fc.source || 'imported';
        state.customFlashcards.push(fc);
        existingIds.add(fc.id);
        count++;
      }
    });
    saveJSON('acit4620_custom_fc', state.customFlashcards);
    return count;
  }

  function exportQuestions() {
    const json = JSON.stringify(state.allQuestions, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'acit4620_questions.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  // ============================================================
  // FLASHCARDS
  // ============================================================
  function startFlashcards() {
    const allFC = [...FLASHCARDS, ...state.customFlashcards];
    state.fcCards = shuffle(allFC);
    state.fcIndex = 0;
    showScreen('flashcard-screen');
    renderFlashcard();
  }

  function renderFlashcard() {
    const card = state.fcCards[state.fcIndex];
    const total = state.fcCards.length;

    $('#fc-progress').textContent = `${state.fcIndex + 1} / ${total}`;

    // Reset card state
    const fcEl = $('#flashcard');
    fcEl.classList.remove('flipped');

    $('#fc-front').innerHTML = `<h2>${card.question}</h2>`;
    $('#fc-back').innerHTML = `<div class="fc-answer">${card.answer}</div>`;

    // Reset buttons
    $('#fc-self-grade').classList.add('hidden');
    $('#fc-flip').classList.remove('hidden');
    $('#fc-next').classList.add('hidden');
  }

  function flipCard() {
    const fcEl = $('#flashcard');
    if (fcEl.classList.contains('flipped')) return; // already flipped
    fcEl.classList.add('flipped');

    // Show grading buttons after flip
    setTimeout(() => {
      $('#fc-self-grade').classList.remove('hidden');
      $('#fc-flip').classList.add('hidden');
    }, 300);
  }

  function gradeFlashcard(grade) {
    // grade: 0=didn't know, 1=partial, 2=knew
    const card = state.fcCards[state.fcIndex];
    const quality = grade === 0 ? 1 : grade === 1 ? 3 : 5;

    // Store in history (flashcard-specific key)
    const hKey = 'fc_' + card.id;
    ensureHistoryFields(hKey);
    state.history[hKey].attempts++;
    if (grade >= 1) state.history[hKey].correct++;
    else state.history[hKey].wrong++;
    calculateSM2(hKey, quality);

    // Session tracking
    state._sessionAnswered++;
    if (grade >= 1) state._sessionCorrect++;

    // Show next button
    $('#fc-self-grade').classList.add('hidden');
    if (state.fcIndex < state.fcCards.length - 1) {
      $('#fc-next').classList.remove('hidden');
    } else {
      // Done with all cards
      alert('You\'ve reviewed all flashcards! Great job!');
      showScreen('home-screen');
      buildHome();
    }
  }

  function nextFlashcard() {
    state.fcIndex++;
    renderFlashcard();
  }

  // ============================================================
  // MATH WALKTHROUGHS
  // ============================================================
  function showWalkthroughList() {
    showScreen('walkthrough-list-screen');

    // Group walkthroughs by module
    const byModule = {};
    WALKTHROUGHS.forEach(wt => {
      if (!byModule[wt.module]) byModule[wt.module] = [];
      byModule[wt.module].push(wt);
    });

    const html = Object.entries(byModule)
      .sort((a, b) => parseInt(a[0]) - parseInt(b[0]))
      .map(([m, wts]) => {
        const items = wts.map(wt =>
          `<div class="wt-list-item" data-wt-id="${wt.id}">
            <h3>${wt.title}</h3>
            <div class="wt-meta">Module ${m}: ${MODULE_NAMES[m]} &middot; ${wt.steps.length} steps</div>
            <div class="wt-item-desc">${wt.description}</div>
          </div>`
        ).join('');
        return items;
      }).join('');

    $('#wt-list').innerHTML = html;

    // Bind click events
    $$('.wt-list-item').forEach(el => {
      el.addEventListener('click', () => startWalkthrough(el.dataset.wtId));
    });
  }

  function startWalkthrough(id) {
    const wt = WALKTHROUGHS.find(w => w.id === id);
    if (!wt) return;

    state.wtCurrent = wt;
    state.wtStepIndex = 0;

    showScreen('walkthrough-screen');

    $('#wt-title').textContent = wt.title;
    $('#wt-desc').textContent = wt.description;

    // Render all steps (hidden initially)
    $('#wt-steps').innerHTML = wt.steps.map((step, i) =>
      `<div class="wt-step" id="wt-step-${i}">
        <span class="wt-step-number">${i + 1}</span>
        <h4>${step.title}</h4>
        <div class="wt-step-content">${step.content}</div>
        ${step.math ? `<div class="wt-step-math">$$${step.math}$$</div>` : ''}
      </div>`
    ).join('');

    // Show first step
    revealNextStep();
    updateRevealButton();
  }

  function revealNextStep() {
    const wt = state.wtCurrent;
    if (!wt || state.wtStepIndex >= wt.steps.length) return;

    const stepEl = $(`#wt-step-${state.wtStepIndex}`);
    stepEl.classList.add('visible');

    // Render KaTeX in the revealed step
    renderMath(stepEl);

    state.wtStepIndex++;
    updateRevealButton();
  }

  function updateRevealButton() {
    const wt = state.wtCurrent;
    if (!wt) return;

    const btn = $('#wt-reveal');
    if (state.wtStepIndex >= wt.steps.length) {
      btn.textContent = 'All steps revealed';
      btn.disabled = true;
    } else {
      btn.textContent = `Reveal Step ${state.wtStepIndex + 1} of ${wt.steps.length}`;
      btn.disabled = false;
    }
  }

  function renderMath(element) {
    if (typeof renderMathInElement === 'function') {
      renderMathInElement(element, {
        delimiters: [
          { left: '$$', right: '$$', display: true },
          { left: '$', right: '$', display: false },
          { left: '\\(', right: '\\)', display: false },
          { left: '\\[', right: '\\]', display: true }
        ],
        throwOnError: false
      });
    }
  }

  // ============================================================
  // FORMULA QUICK REFERENCE
  // ============================================================
  function showFormulas() {
    $('#formula-modal').classList.remove('hidden');
    $('#formula-search').value = '';
    renderFormulas(FORMULAS);
  }

  function renderFormulas(formulas) {
    // Group by category
    const groups = {};
    formulas.forEach(f => {
      if (!groups[f.category]) groups[f.category] = [];
      groups[f.category].push(f);
    });

    const html = Object.entries(groups).map(([cat, items]) =>
      `<div class="formula-group">
        <h3>${cat}</h3>
        ${items.map(f =>
          `<div class="formula-item">
            <span class="formula-name">${f.name}</span>
            <span class="formula-math">$${f.formula}$</span>
          </div>`
        ).join('')}
      </div>`
    ).join('');

    $('#formula-list').innerHTML = html;

    // Render KaTeX
    renderMath($('#formula-list'));
  }

  function filterFormulas(query) {
    const q = query.toLowerCase().trim();
    if (!q) {
      renderFormulas(FORMULAS);
      return;
    }
    const filtered = FORMULAS.filter(f =>
      f.name.toLowerCase().includes(q) ||
      f.category.toLowerCase().includes(q)
    );
    renderFormulas(filtered);
  }

  // ============================================================
  // HAND IN QUIZ (Early Submit)
  // ============================================================
  function handInQuiz() {
    const answered = Object.keys(state.answers).length;
    const total = state.quizQuestions.length;
    if (!confirm(`Hand in quiz? ${answered} of ${total} questions answered. Unanswered questions will be marked wrong.`)) return;
    finishQuiz();
  }

  // ============================================================
  // STUDY GUIDE
  // ============================================================
  function showStudyGuideList() {
    if (typeof STUDY_GUIDES === 'undefined' || STUDY_GUIDES.length === 0) {
      alert('No study guides available yet.');
      return;
    }

    showScreen('sg-list-screen');

    // Group by module
    const byModule = {};
    STUDY_GUIDES.forEach(sg => {
      if (!byModule[sg.module]) byModule[sg.module] = [];
      byModule[sg.module].push(sg);
    });

    const html = Object.entries(byModule)
      .sort((a, b) => parseInt(a[0]) - parseInt(b[0]))
      .map(([m, guides]) => {
        const items = guides.map(sg =>
          `<div class="sg-list-item" data-sg-id="${sg.id}">
            <h3>${sg.title}</h3>
            <div class="sg-meta">Module ${m}: ${MODULE_NAMES[m]} &middot; ${sg.sections.length} sections</div>
            <div class="sg-item-desc">${sg.description}</div>
          </div>`
        ).join('');
        return items;
      }).join('');

    $('#sg-list').innerHTML = html;

    $$('.sg-list-item').forEach(el => {
      el.addEventListener('click', () => startStudyGuide(el.dataset.sgId));
    });
  }

  function startStudyGuide(id) {
    const sg = STUDY_GUIDES.find(g => g.id === id);
    if (!sg) return;

    state.sgCurrent = sg;
    state.sgSectionIndex = 0;

    showScreen('sg-screen');

    $('#sg-tag').textContent = `Module ${sg.module}: ${MODULE_NAMES[sg.module]}`;
    $('#sg-title').textContent = sg.title;
    $('#sg-desc').textContent = sg.description;

    // Render all sections (hidden initially)
    $('#sg-sections').innerHTML = sg.sections.map((sec, i) =>
      `<div class="sg-section" id="sg-section-${i}">
        <span class="sg-section-number">${i + 1}</span>
        <h4>${sec.title}</h4>
        <div class="sg-section-content">${sec.content}</div>
        ${sec.math ? `<div class="sg-section-math">$$${sec.math}$$</div>` : ''}
      </div>`
    ).join('');

    // Hide related and test button
    $('#sg-related').classList.add('hidden');
    $('#sg-test').classList.add('hidden');

    // Reveal first section
    revealNextSGSection();
    updateSGRevealButton();
  }

  function revealNextSGSection() {
    const sg = state.sgCurrent;
    if (!sg || state.sgSectionIndex >= sg.sections.length) return;

    const secEl = $(`#sg-section-${state.sgSectionIndex}`);
    secEl.classList.add('visible');
    renderMath(secEl);

    state.sgSectionIndex++;
    updateSGRevealButton();
  }

  function updateSGRevealButton() {
    const sg = state.sgCurrent;
    if (!sg) return;

    const btn = $('#sg-reveal');
    if (state.sgSectionIndex >= sg.sections.length) {
      btn.textContent = 'All sections revealed';
      btn.disabled = true;
      // Mark study guide as read
      const readGuides = loadJSON('acit4620_read_guides') || [];
      if (!readGuides.includes(sg.id)) {
        readGuides.push(sg.id);
        saveJSON('acit4620_read_guides', readGuides);
      }
      // Show Test Yourself if there are related questions
      if (sg.relatedQuestions && sg.relatedQuestions.length > 0) {
        $('#sg-test').classList.remove('hidden');
        showSGRelated();
      }
    } else {
      btn.textContent = `Reveal Section ${state.sgSectionIndex + 1} of ${sg.sections.length}`;
      btn.disabled = false;
    }
  }

  function showSGRelated() {
    const sg = state.sgCurrent;
    if (!sg || !sg.relatedQuestions || sg.relatedQuestions.length === 0) return;

    const questions = sg.relatedQuestions
      .map(id => state.allQuestions.find(q => q.id === id))
      .filter(Boolean);

    if (questions.length === 0) return;

    const relEl = $('#sg-related');
    relEl.classList.remove('hidden');
    relEl.innerHTML = `
      <h3>Related Questions (${questions.length})</h3>
      <div class="sg-related-list">
        ${questions.map(q => `<div class="sg-related-item">&bull; ${q.question.substring(0, 100)}${q.question.length > 100 ? '...' : ''}</div>`).join('')}
      </div>
    `;
  }

  function startSGMiniQuiz() {
    const sg = state.sgCurrent;
    if (!sg || !sg.relatedQuestions || sg.relatedQuestions.length === 0) return;

    const questions = sg.relatedQuestions
      .map(id => state.allQuestions.find(q => q.id === id))
      .filter(Boolean);

    if (questions.length === 0) {
      alert('No matching questions found.');
      return;
    }

    state.quizQuestions = shuffle(questions);
    state.currentIndex = 0;
    state.answers = {};
    state.results = {};
    state.mode = 'all'; // treat as normal quiz
    state.timerSeconds = 0;
    $('#quiz-timer').classList.add('hidden');

    showScreen('quiz-screen');
    $('#btn-formulas').classList.remove('hidden');
    renderQuestion();
  }

  // ============================================================
  // QUICK RECAP
  // ============================================================
  function showRecap() {
    if (typeof QUICK_RECAPS === 'undefined' || QUICK_RECAPS.length === 0) {
      alert('No recaps available yet.');
      return;
    }

    showScreen('recap-screen');

    const html = QUICK_RECAPS.map(qr => {
      const formulasHtml = qr.formulas.length > 0 ? `
        <div class="recap-section-label">Key Formulas</div>
        <div class="recap-formulas">
          ${qr.formulas.map(f => `<div class="recap-formula-card">
            <div class="recap-formula-name">${f.name}</div>
            <div class="recap-formula-tex">$${f.tex}$</div>
          </div>`).join('')}
        </div>` : '';

      const trapsHtml = qr.traps.length > 0 ? `
        <div class="recap-section-label">Exam Traps</div>
        <div class="recap-traps"><ul>
          ${qr.traps.map(t => `<li>${t}</li>`).join('')}
        </ul></div>` : '';

      return `<div class="recap-module">
        <button class="recap-module-toggle" data-recap-id="${qr.id}">
          <span>M${qr.module}: ${qr.title}</span>
          <span class="recap-arrow">▼</span>
        </button>
        <div class="recap-module-body">
          <div class="recap-section-label">Key Facts</div>
          <ul class="recap-bullets">
            ${qr.bullets.map(b => `<li>${b}</li>`).join('')}
          </ul>
          ${formulasHtml}
          ${trapsHtml}
        </div>
      </div>`;
    }).join('');

    $('#recap-list').innerHTML = html;

    // Bind toggle
    $$('.recap-module-toggle').forEach(btn => {
      btn.addEventListener('click', () => {
        const mod = btn.closest('.recap-module');
        mod.classList.toggle('open');
        // Render math on first open
        if (mod.classList.contains('open')) {
          renderMath(mod);
        }
      });
    });
  }

  // ============================================================
  // SESSION STATS & STUDY STREAK
  // ============================================================
  function getTodayStr() {
    return new Date().toISOString().slice(0, 10);
  }

  function startSession() {
    state._sessionStart = Date.now();
    state._sessionAnswered = 0;
    state._sessionCorrect = 0;
  }

  function endSession() {
    if (!state._sessionStart) return;
    const duration = Math.round((Date.now() - state._sessionStart) / 1000);
    if (state._sessionAnswered > 0) {
      state.sessions.push({
        date: getTodayStr(),
        duration,
        answered: state._sessionAnswered,
        correct: state._sessionCorrect
      });
      saveJSON('acit4620_sessions', state.sessions);
      updateStreak();
    }
    state._sessionStart = null;
  }

  function updateStreak() {
    const today = getTodayStr();
    const s = state.streak;
    if (s.lastStudyDate === today) return;
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = yesterday.toISOString().slice(0, 10);
    if (s.lastStudyDate === yesterdayStr) {
      s.currentStreak++;
    } else {
      s.currentStreak = 1;
    }
    s.lastStudyDate = today;
    if (s.currentStreak > s.longestStreak) s.longestStreak = s.currentStreak;
    saveJSON('acit4620_streak', s);
  }

  // ============================================================
  // MISTAKE JOURNAL
  // ============================================================
  function recordMistakeTag(tag) {
    const q = state.quizQuestions[state.currentIndex];
    state.mistakes[q.id] = {
      tag,
      wrongCount: (state.mistakes[q.id]?.wrongCount || 0) + 1,
      correctStreak: 0,
      lastWrong: getTodayStr(),
      module: q.module,
      questionText: q.question
    };
    saveJSON('acit4620_mistakes', state.mistakes);
    state.confidence[q.id] = 'wrong';
    saveJSON('acit4620_confidence', state.confidence);
    calculateSM2(q.id, 1);
    $('#mistake-tag-prompt').classList.add('hidden');
  }

  function updateMistakeOnCorrect(qid) {
    if (!state.mistakes[qid]) return;
    state.mistakes[qid].correctStreak++;
    if (state.mistakes[qid].correctStreak >= 2) {
      delete state.mistakes[qid];
    }
    saveJSON('acit4620_mistakes', state.mistakes);
  }

  function showMistakeJournal() {
    showScreen('mistake-screen');
    renderMistakeJournal();
  }

  function renderMistakeJournal(filterTag) {
    const entries = Object.entries(state.mistakes);
    const filtered = filterTag ? entries.filter(([, m]) => m.tag === filterTag) : entries;
    const tags = ['Confused concepts', "Didn't know", 'Misread', 'Careless'];
    const allActive = !filterTag ? 'active' : '';
    let pillsHtml = `<button class="btn btn-sm mistake-filter-pill ${allActive}" data-filter-tag="">All (${entries.length})</button>`;
    pillsHtml += tags.map(t => {
      const count = entries.filter(([, m]) => m.tag === t).length;
      const active = filterTag === t ? 'active' : '';
      return `<button class="btn btn-sm mistake-filter-pill ${active}" data-filter-tag="${t}">${t} (${count})</button>`;
    }).join('');
    $('#mistake-pills').innerHTML = pillsHtml;

    // Group by tag
    const byTag = {};
    filtered.forEach(([qid, m]) => {
      if (!byTag[m.tag]) byTag[m.tag] = [];
      byTag[m.tag].push({ qid, ...m });
    });

    let listHtml = '';
    if (filtered.length === 0) {
      listHtml = '<p style="text-align:center;color:var(--text-dim);padding:20px;">No mistakes recorded yet. Take a quiz and learn from your wrong answers!</p>';
    } else {
      Object.entries(byTag).forEach(([tag, items]) => {
        listHtml += `<h3 class="mistake-group-label">${tag}</h3>`;
        items.forEach(item => {
          listHtml += `<div class="mistake-item">
            <div class="mistake-item-module">M${item.module}: ${MODULE_NAMES[item.module]}</div>
            <div class="mistake-item-text">${item.questionText}</div>
            <div class="mistake-item-meta">Wrong ${item.wrongCount}x &middot; Last: ${item.lastWrong}</div>
          </div>`;
        });
      });
    }
    $('#mistake-list').innerHTML = listHtml;

    const drillBtn = $('#btn-drill-mistakes');
    if (filtered.length > 0) {
      drillBtn.textContent = `Drill Mistakes (${filtered.length})`;
      drillBtn.classList.remove('hidden');
    } else {
      drillBtn.classList.add('hidden');
    }

    $$('.mistake-filter-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        renderMistakeJournal(btn.dataset.filterTag || null);
      });
    });
  }

  function drillMistakes() {
    const mistakeIds = Object.keys(state.mistakes);
    const questions = mistakeIds
      .map(id => state.allQuestions.find(q => q.id === id))
      .filter(Boolean);
    if (questions.length === 0) {
      alert('No mistakes to drill!');
      return;
    }
    state.quizQuestions = shuffle(questions);
    state.currentIndex = 0;
    state.answers = {};
    state.results = {};
    state.mode = 'all';
    state.timerSeconds = 0;
    $('#quiz-timer').classList.add('hidden');
    showScreen('quiz-screen');
    $('#btn-formulas').classList.remove('hidden');
    renderQuestion();
  }

  // ============================================================
  // PASS/FAIL PREDICTOR
  // ============================================================
  function buildPredictorContent() {
    const totalAttempted = Object.values(state.history).filter(h => h.attempts > 0).length;
    if (totalAttempted < 5) {
      return `<h2>Pass/Fail Predictor</h2>
        <p class="predictor-msg">Take a quiz first (need at least 5 questions attempted)</p>`;
    }

    function computeTypeAccuracy(type) {
      const qs = state.allQuestions.filter(q => q.type === type);
      let attempted = 0, correct = 0;
      qs.forEach(q => {
        const h = state.history[q.id];
        if (h && h.attempts > 0) { attempted++; if (h.correct > h.wrong) correct++; }
      });
      return attempted > 0 ? correct / attempted : 0;
    }

    const tfAcc = computeTypeAccuracy('truefalse');
    const singleAcc = computeTypeAccuracy('single');
    const multiAcc = computeTypeAccuracy('multi');

    // Written estimate: 70% flashcard performance + 30% study guide completion
    let fcPerf = 0;
    const fcKeys = Object.keys(state.history).filter(k => k.startsWith('fc_'));
    if (fcKeys.length > 0) {
      const fcCorrect = fcKeys.filter(k => state.history[k].correct > state.history[k].wrong).length;
      fcPerf = fcCorrect / fcKeys.length;
    }
    const readGuides = loadJSON('acit4620_read_guides') || [];
    const totalGuides = typeof STUDY_GUIDES !== 'undefined' ? STUDY_GUIDES.length : 1;
    const sgCompletion = readGuides.length / Math.max(totalGuides, 1);
    const writtenEst = 0.7 * fcPerf + 0.3 * sgCompletion;

    const tfScore = 5 * tfAcc;
    const singleScore = 30 * singleAcc;
    const multiScore = 5 * multiAcc;
    const writtenScore = 60 * writtenEst;
    const totalScore = Math.round(tfScore + singleScore + multiScore + writtenScore);
    const color = totalScore >= 70 ? 'var(--success)' : totalScore >= 50 ? 'var(--warning)' : 'var(--error)';
    const verdict = totalScore >= 70 ? 'PASS' : totalScore >= 50 ? 'BORDERLINE' : 'AT RISK';

    const components = [
      { name: 'True/False (5 pts)', accuracy: tfAcc, weight: 5 },
      { name: 'Single Choice (30 pts)', accuracy: singleAcc, weight: 30 },
      { name: 'Multiple Choice (5 pts)', accuracy: multiAcc, weight: 5 },
      { name: 'Written/Math (60 pts)', accuracy: writtenEst, weight: 60 }
    ];
    const focusAreas = components
      .map(c => ({ ...c, gap: (1 - c.accuracy) * c.weight }))
      .sort((a, b) => b.gap - a.gap)
      .slice(0, 3)
      .filter(c => c.gap > 0);

    const focusHtml = focusAreas.map(c => {
      const pct = Math.round(c.accuracy * 100);
      return `<div class="predictor-focus-item"><span>${c.name}</span><span style="color:${pct >= 70 ? 'var(--success)' : pct >= 50 ? 'var(--warning)' : 'var(--error)'}">${pct}%</span></div>`;
    }).join('');

    return `<h2>Pass/Fail Predictor</h2>
      <div class="predictor-score" style="color:${color}">
        <span class="predictor-pct">${totalScore}/100</span>
        <span class="predictor-verdict">${verdict}</span>
      </div>
      <div class="predictor-breakdown">
        <div class="predictor-row"><span>T/F (5 pts)</span><span>${Math.round(tfScore * 10) / 10}</span></div>
        <div class="predictor-row"><span>Single (30 pts)</span><span>${Math.round(singleScore * 10) / 10}</span></div>
        <div class="predictor-row"><span>Multi (5 pts)</span><span>${Math.round(multiScore * 10) / 10}</span></div>
        <div class="predictor-row"><span>Written (60 pts)</span><span>${Math.round(writtenScore * 10) / 10}</span></div>
      </div>
      ${focusAreas.length > 0 ? `<div class="predictor-focus"><h3>Focus Areas</h3>${focusHtml}</div>` : ''}`;
  }

  // ============================================================
  // EXPLAIN-IT-BACK MODE
  // ============================================================
  function startExplainItBack() {
    const allFC = typeof FLASHCARDS !== 'undefined' ? [...FLASHCARDS, ...state.customFlashcards] : [...state.customFlashcards];
    if (allFC.length === 0) {
      alert('No flashcards available.');
      return;
    }
    state.eibCards = shuffle(allFC);
    state.eibIndex = 0;
    showScreen('eib-screen');
    renderEIBQuestion();
  }

  function renderEIBQuestion() {
    const card = state.eibCards[state.eibIndex];
    const total = state.eibCards.length;
    $('#eib-progress').textContent = `${state.eibIndex + 1} / ${total}`;
    $('#eib-question').textContent = card.question;
    $('#eib-textarea').value = '';
    $('#eib-reveal-btn').disabled = true;
    $('#eib-reveal-btn').classList.remove('hidden');
    $('#eib-comparison').classList.add('hidden');
    $('#eib-grade-buttons').classList.add('hidden');
    $('#eib-next-btn').classList.add('hidden');
  }

  function revealEIBAnswer() {
    const card = state.eibCards[state.eibIndex];
    const userAnswer = $('#eib-textarea').value.trim();
    if (!userAnswer) { alert('Type your explanation first!'); return; }
    $('#eib-user-answer').textContent = userAnswer;
    $('#eib-model-answer').textContent = card.answer;
    $('#eib-comparison').classList.remove('hidden');
    $('#eib-grade-buttons').classList.remove('hidden');
    $('#eib-reveal-btn').classList.add('hidden');
    renderMath($('#eib-model-answer'));
  }

  function gradeEIB(grade) {
    const card = state.eibCards[state.eibIndex];
    const quality = grade === 0 ? 1 : grade === 1 ? 3 : 5;
    const hKey = 'eib_' + card.id;
    ensureHistoryFields(hKey);
    state.history[hKey].attempts++;
    if (grade >= 1) state.history[hKey].correct++;
    else state.history[hKey].wrong++;
    calculateSM2(hKey, quality);
    state._sessionAnswered++;
    if (grade === 2) state._sessionCorrect++;
    $('#eib-grade-buttons').classList.add('hidden');
    if (state.eibIndex < state.eibCards.length - 1) {
      $('#eib-next-btn').classList.remove('hidden');
    } else {
      alert("You've completed all cards! Great job!");
      showScreen('home-screen');
      buildHome();
    }
  }

  function nextEIB() {
    state.eibIndex++;
    renderEIBQuestion();
  }

  // ============================================================
  // SHARE RESULTS
  // ============================================================
  function shareResults() {
    const total = state.quizQuestions.length;
    const correct = Object.values(state.results).filter(Boolean).length;
    const pct = Math.round((correct / total) * 100);
    const date = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

    const byModule = {};
    state.quizQuestions.forEach(q => {
      if (!byModule[q.module]) byModule[q.module] = { name: MODULE_NAMES[q.module], total: 0, correct: 0 };
      byModule[q.module].total++;
      if (state.results[q.id]) byModule[q.module].correct++;
    });

    const moduleLines = Object.entries(byModule)
      .sort((a, b) => parseInt(a[0]) - parseInt(b[0]))
      .map(([m, d]) => {
        const p = Math.round((d.correct / d.total) * 100);
        const filled = Math.round(p / 10);
        const bar = '\u2588'.repeat(filled) + '\u2591'.repeat(10 - filled);
        return `  M${m} ${d.name.padEnd(20)} ${bar} ${p}% (${d.correct}/${d.total})`;
      }).join('\n');

    const emoji = pct >= 70 ? '\uD83D\uDFE2' : pct >= 50 ? '\uD83D\uDFE1' : '\uD83D\uDD34';
    const text = `${emoji} ACIT4620 Quiz Results \u2014 ${date}\n\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\nScore: ${correct}/${total} (${pct}%)\n\n${moduleLines}\n\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\u2501\nStudied with ACIT4620 Exam Prep`;

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => {
        const btn = $('#btn-share');
        btn.textContent = 'Copied!';
        setTimeout(() => { btn.textContent = 'Share Results'; }, 2000);
      }).catch(() => fallbackCopy(text));
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    const btn = $('#btn-share');
    btn.textContent = 'Copied!';
    setTimeout(() => { btn.textContent = 'Share Results'; }, 2000);
  }

  // ============================================================
  // BATTLE PLAN & GAP FILLER
  // ============================================================
  function buildBattlePlan() {
    const examDate = loadJSON('acit4620_exam_date');
    const container = $('#battle-plan');

    if (!examDate) {
      container.innerHTML = `<div class="bp-card">
        <h2>Exam Countdown</h2>
        <div class="bp-set-date">
          <p>Set your exam date to get a focused study plan</p>
          <input type="date" id="exam-date-input" class="bp-date-input">
          <button id="btn-set-exam" class="btn btn-primary btn-sm">Set</button>
        </div>
      </div>`;
      const setBtn = $('#btn-set-exam');
      if (setBtn) {
        setBtn.addEventListener('click', () => {
          const val = $('#exam-date-input').value;
          if (val) { saveJSON('acit4620_exam_date', val); buildBattlePlan(); }
        });
      }
      return;
    }

    const now = new Date();
    const exam = new Date(examDate + 'T23:59:59');
    const diffMs = exam - now;
    const daysLeft = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));

    // Build task list based on current data
    const tasks = [];

    // 1. Content gaps
    const allFC = typeof FLASHCARDS !== 'undefined' ? [...FLASHCARDS, ...state.customFlashcards] : [...state.customFlashcards];
    const fcPerMod = {};
    allFC.forEach(fc => { fcPerMod[fc.module] = (fcPerMod[fc.module] || 0) + 1; });
    const thinModules = Object.keys(MODULE_NAMES).filter(m => (fcPerMod[parseInt(m)] || 0) < 4);
    if (thinModules.length > 0) {
      tasks.push({ label: `Generate flashcards for ${thinModules.length} weak modules`, action: 'gap-fill', priority: 1 });
    }

    // 2. Weakest module quiz
    const modules = [...new Set(state.allQuestions.map(q => q.module))];
    let weakestMod = null, weakestPct = 100;
    modules.forEach(m => {
      const { pct } = getModuleMastery(m);
      if (pct < weakestPct) { weakestPct = pct; weakestMod = m; }
    });
    if (weakestMod !== null && weakestPct < 80) {
      tasks.push({ label: `Quiz: M${weakestMod} ${MODULE_NAMES[weakestMod]} (${weakestPct}%)`, action: 'weak-quiz', priority: 2 });
    }

    // 3. Flashcards
    if (allFC.length > 0) {
      tasks.push({ label: `Flashcards: Review all ${allFC.length} cards`, action: 'flashcards', priority: 3 });
    }

    // 4. Explain-It-Back
    if (allFC.length > 0) {
      tasks.push({ label: 'Explain-It-Back: Written section prep', action: 'eib', priority: 4 });
    }

    // 5. Mistake drill
    const mistakeCount = Object.keys(state.mistakes).length;
    if (mistakeCount > 0) {
      tasks.push({ label: `Drill ${mistakeCount} mistakes`, action: 'drill-mistakes', priority: 5 });
    }

    // 6. Exam sim
    tasks.push({ label: 'Full exam simulation (3h timed)', action: 'exam-sim', priority: 6 });

    // 7. Quick recap
    if (typeof QUICK_RECAPS !== 'undefined' && QUICK_RECAPS.length > 0) {
      tasks.push({ label: 'Quick recap: All modules', action: 'recap', priority: 7 });
    }

    const urgencyClass = daysLeft <= 1 ? 'bp-urgent' : daysLeft <= 3 ? 'bp-soon' : '';
    const daysText = daysLeft === 0 ? 'EXAM TODAY' : daysLeft === 1 ? 'EXAM TOMORROW' : `EXAM IN ${daysLeft} DAYS`;

    const tasksHtml = tasks.sort((a, b) => a.priority - b.priority).map(t =>
      `<div class="bp-task" data-bp-action="${t.action}">
        <span class="bp-task-label">${t.label}</span>
        <span class="bp-task-go">&rarr;</span>
      </div>`
    ).join('');

    container.innerHTML = `<div class="bp-card ${urgencyClass}">
      <div class="bp-header">
        <div class="bp-countdown">${daysText}</div>
        <button id="btn-clear-exam" class="btn btn-sm btn-secondary">&times;</button>
      </div>
      <div class="bp-tasks">${tasksHtml}</div>
    </div>`;

    // Bind task clicks
    container.querySelectorAll('.bp-task').forEach(el => {
      el.addEventListener('click', () => executeBattleTask(el.dataset.bpAction));
    });
    const clearBtn = $('#btn-clear-exam');
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        localStorage.removeItem('acit4620_exam_date');
        buildBattlePlan();
      });
    }
  }

  function executeBattleTask(action) {
    switch (action) {
      case 'gap-fill':
        showGapPrompt();
        break;
      case 'weak-quiz': {
        const modules = [...new Set(state.allQuestions.map(q => q.module))];
        let w = 0, wp = 100;
        modules.forEach(m => { const { pct } = getModuleMastery(m); if (pct < wp) { wp = pct; w = m; } });
        const pool = shuffle(state.allQuestions.filter(q => q.module === w)).slice(0, 20);
        state.quizQuestions = pool;
        state.currentIndex = 0;
        state.answers = {};
        state.results = {};
        state.mode = 'all';
        state.timerSeconds = 0;
        $('#quiz-timer').classList.add('hidden');
        showScreen('quiz-screen');
        $('#btn-formulas').classList.remove('hidden');
        renderQuestion();
        break;
      }
      case 'flashcards': startFlashcards(); break;
      case 'eib': startExplainItBack(); break;
      case 'drill-mistakes': drillMistakes(); break;
      case 'exam-sim': state.mode = 'exam'; startQuiz(); break;
      case 'recap': showRecap(); break;
    }
  }

  function showGapPrompt() {
    const allFC = typeof FLASHCARDS !== 'undefined' ? [...FLASHCARDS, ...state.customFlashcards] : [...state.customFlashcards];
    const fcPerMod = {};
    allFC.forEach(fc => { fcPerMod[fc.module] = (fcPerMod[fc.module] || 0) + 1; });

    const qByType = { single: 0, multi: 0, truefalse: 0 };
    state.allQuestions.forEach(q => { qByType[q.type] = (qByType[q.type] || 0) + 1; });

    const mods = Object.keys(MODULE_NAMES);
    const thinFC = mods.filter(m => (fcPerMod[parseInt(m)] || 0) < 6);

    const gapLines = [];
    thinFC.forEach(m => {
      const count = fcPerMod[parseInt(m)] || 0;
      gapLines.push(`- Module ${m} (${MODULE_NAMES[m]}): ${count} flashcards, need ${Math.max(6 - count, 3)} more`);
    });
    if (qByType.multi < 25) gapLines.push(`- Multi-choice questions: have ${qByType.multi}, need ${25 - qByType.multi} more`);

    const fcModuleList = thinFC.map(m => `Module ${m} (${MODULE_NAMES[m]})`).join(', ');
    const ts = Date.now();

    const prompt = `I need study content for my ACIT4620 Computational Intelligence exam. Please generate BOTH flashcards and quiz questions to fill my content gaps.

CONTENT GAPS TO FILL:
${gapLines.join('\n')}

TASK 1: Generate flashcards for: ${fcModuleList}
Generate 5-8 flashcards per module listed above. Each flashcard should test a concept likely to appear in the written section of the exam (sections 4-8, worth 60% of the grade).

TASK 2: Generate 15 additional multi-choice questions across all modules.

IMPORTANT: Output a single JSON object with two keys. No markdown, no explanation, ONLY the JSON:

{
  "flashcards": [
    {
      "id": "fc_import_${ts}_001",
      "module": 0,
      "topic": "Topic Name",
      "question": "Explain/define/compare...",
      "answer": "Detailed answer (2-5 sentences or bullet points)...",
      "keywords": ["keyword1", "keyword2"],
      "source": "generated"
    }
  ],
  "questions": [
    {
      "id": "q_import_${ts}_001",
      "module": 0,
      "topic": "Topic Name",
      "type": "multi",
      "question": "Which of the following are correct about X?",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correct": [0, 2],
      "explanation": "Explanation of the correct answers.",
      "source": "generated"
    }
  ]
}

Module numbers: 0=AI/CI Overview, 1=Neural Networks, 2=Deep Learning, 3=Fuzzy Systems, 4=Hybrid CI (ANFIS, neuro-evolution), 5=Complex Networks, 6=Future of AI

For flashcards:
- Questions should require detailed written answers (not yes/no)
- Cover key formulas, comparisons, definitions, and exam-likely topics
- Answers should be exam-quality (what you'd write on a test)
- Use sequential IDs: fc_import_${ts}_001, fc_import_${ts}_002, etc.

For questions:
- Focus on "multi" type (multiple correct answers) since I'm short on those
- Include some "truefalse" and "single" types too
- Use sequential IDs: q_import_${ts}_001, q_import_${ts}_002, etc.`;

    $('#gap-prompt').value = prompt;
    $('#gap-modal').classList.remove('hidden');
  }

  function copyGapPrompt() {
    const ta = $('#gap-prompt');
    ta.select();
    navigator.clipboard.writeText(ta.value).then(() => {
      const btn = $('#copy-gap');
      btn.textContent = 'Copied!';
      setTimeout(() => { btn.textContent = 'Copy to Clipboard'; }, 2000);
    }).catch(() => {
      document.execCommand('copy');
      const btn = $('#copy-gap');
      btn.textContent = 'Copied!';
      setTimeout(() => { btn.textContent = 'Copy to Clipboard'; }, 2000);
    });
  }

  // ---- BOOT ----
  document.addEventListener('DOMContentLoaded', init);
})();
