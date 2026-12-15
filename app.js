// Telegram даёт объект Telegram.WebApp, когда приложение открыто внутри Telegram.
const tg = window.Telegram && window.Telegram.WebApp;
const inTelegram = tg && tg.initData; // в обычном браузере initData пустая
if (tg) tg.ready();

// Тема: внутри Telegram — как в Telegram, в браузере — как в системе.
function applyTheme() {
  const dark = tg && tg.colorScheme
    ? tg.colorScheme === 'dark'
    : matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  if (inTelegram && tg.isVersionAtLeast('6.1')) {
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
    tg.setHeaderColor(bg);
    tg.setBackgroundColor(bg);
  }
}
applyTheme();
if (tg) tg.onEvent('themeChanged', applyTheme);

// Хранилище: внутри Telegram — CloudStorage (облако Telegram),
// в обычном браузере — localStorage, чтобы можно было проверять без телефона.
const storage = {
  get(key) {
    if (!inTelegram) return Promise.resolve(localStorage.getItem(key));
    return new Promise((ok, fail) =>
      tg.CloudStorage.getItem(key, (err, value) => (err ? fail(err) : ok(value || null))));
  },
  set(key, value) {
    if (!inTelegram) return Promise.resolve(localStorage.setItem(key, value));
    return new Promise((ok, fail) =>
      tg.CloudStorage.setItem(key, value, (err) => (err ? fail(err) : ok())));
  },
};

const $ = (id) => document.getElementById(id);
let content;
let currentExam;
let mistakes = []; // id вопросов, на которые ответили неверно (для работы над ошибками)
let test;          // текущий тест: вопросы, номер текущего, сколько верных
let profile;
// Прогресс по темам: { t3: { seen: 'битовая маска в base64', ok: верных ответов, all: всего ответов } }.
// Маска — по биту на вопрос: 2988 вопросов ≈ 700 символов, влезает в одно значение CloudStorage (4096).
let progress = {};
let flags = []; // id вопросов, где ответ из сборника вызывает сомнения

const TEST_SIZE = 10;
// Пробная аккредитация. Цифры по правилам первичной аккредитации СПО — сверяй с fmza.ru, если правила поменяются.
const EXAM_SIZE = 60;
const EXAM_MINUTES = 60;
const EXAM_PASS = 0.7;
let timerId;

// Русские окончания: plural(5, ['вопрос', 'вопроса', 'вопросов']) → «вопросов».
function plural(n, [one, few, many]) {
  const d = n % 10, dd = n % 100;
  if (d === 1 && dd !== 11) return one;
  if (d >= 2 && d <= 4 && (dd < 12 || dd > 14)) return few;
  return many;
}

// Иконки тем (линейные, 24×24). shortcut: привязаны к id тем t1–t10; для новой темы добавь сюда строку, иначе будет точка.
const TOPIC_ICONS = {
  t1: '<path d="M8 3c0 5 8 5 8 9s-8 4-8 9"/><path d="M16 3c0 5-8 5-8 9s8 4 8 9"/><path d="M9 7h6M9 17h6"/>',
  t2: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
  t3: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
  t4: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M8 12h8M8 16h5"/>',
  t5: '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/>',
  t6: '<path d="M3 10l9-7 9 7v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v6M9 14h6"/>',
  t7: '<path d="M2 4v16"/><path d="M2 8h18a2 2 0 0 1 2 2v10"/><path d="M2 17h20"/><path d="M6 8v9"/>',
  t8: '<path d="M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z"/>',
  t9: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.12 15.88M14.47 14.48 20 20M8.12 8.12 12 12"/>',
  t10: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
};
const topicIcon = (id) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TOPIC_ICONS[id] || '<circle cx="12" cy="12" r="2"/>'}</svg>`;

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

// Лёгкая вибрация телефона в Telegram (в браузере ничего не делает).
function haptic(kind) {
  if (!inTelegram || !tg.isVersionAtLeast('6.1')) return;
  if (kind === 'select') tg.HapticFeedback.selectionChanged();
  else tg.HapticFeedback.notificationOccurred(kind); // 'success', 'warning' или 'error'
}

const ICON_OK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-label="верно"><polyline points="20 6 9 17 4 12"/></svg>';
const ICON_BAD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-label="неверно"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

// Защищает от того, что знаки < > в тексте (например «<37 °C») сломают страницу.
const esc = (s) => String(s).replace(/[&<>"]/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Вопрос «да/нет»: в Telegram — его собственное окно, в браузере — обычное.
function ask(text) {
  if (inTelegram && tg.isVersionAtLeast('6.2')) return new Promise((ok) => tg.showConfirm(text, ok));
  return Promise.resolve(confirm(text));
}

function show(screenId) {
  for (const id of ['register', 'home', 'theory', 'quiz', 'result', 'flagged', 'search']) $(id).hidden = id !== screenId;
}

function fillSelect(select, items, placeholder) {
  select.innerHTML = `<option value="">${placeholder}</option>` +
    items.map((it) => `<option value="${it.id}">${it.title}</option>`).join('');
}

async function showHome(p) {
  profile = p;
  const spec = content.specialties.find((s) => s.id === p.specialty);
  const exam = spec && spec.exams.find((e) => e.id === p.exam);
  currentExam = exam;
  $('summary').textContent = spec ? spec.title : '?';
  $('exam-title').textContent = exam ? exam.title : '?';
  const total = exam ? exam.topics.reduce((sum, t) => sum + t.questions.length, 0) : 0;
  const nTopics = exam ? exam.topics.length : 0;
  const seenTotal = exam ? exam.topics.reduce((sum, t) => sum + topicStats(t).seen, 0) : 0;
  // Специальность без загруженных вопросов: показываем только подсказку.
  const empty = total === 0;
  $('empty-note').hidden = !empty;
  for (const id of ['stats', 'exam-card', 'search-open', 'topics-label', 'home-actions']) $(id).hidden = empty;
  $('stats').textContent =
    `${total} ${plural(total, ['вопрос', 'вопроса', 'вопросов'])} · ${nTopics} ${plural(nTopics, ['тема', 'темы', 'тем'])}` +
    (seenTotal ? ` · пройдено ${seenTotal}` : '');

  const chosen = JSON.parse((await storage.get('topics')) || '[]');
  $('topics').innerHTML = (exam ? exam.topics : []).map((t, i) => {
    const errs = mistakeCount(t.id);
    const st = topicStats(t);
    const share = st.seen / t.questions.length;
    const meta = st.seen
      ? `${st.seen} / ${t.questions.length} · ${Math.round((st.ok / st.all) * 100)}% верно`
      : `${t.questions.length} ${plural(t.questions.length, ['вопрос', 'вопроса', 'вопросов'])}`;
    return `
    <label class="topic">
      <span class="icon">${topicIcon(t.id)}</span>
      <span class="body">
        <span class="title">${esc(t.title)}</span>
        <span class="meta-line mono">${meta}${errs ? ` · <span class="errors">${errs} ${plural(errs, ['ошибка', 'ошибки', 'ошибок'])}</span>` : ''}</span>
        ${st.seen ? `<span class="bar"><span style="width:${Math.max(2, share * 100)}%"></span></span>` : ''}
      </span>
      <input type="checkbox" value="${t.id}" ${chosen.includes(t.id) ? 'checked' : ''} aria-label="${esc(t.title)}">
    </label>`;
  }).join('');
  // Ошибки и отметки хранятся общим списком для всех специальностей — считаем только текущие.
  const myMistakes = mistakes.filter(findQuestion).length;
  const myFlags = flags.filter(findQuestion).length;
  $('review').textContent = myMistakes ? `Ошибки · ${myMistakes}` : 'Ошибки';
  $('review').disabled = myMistakes === 0;
  $('flags-link').hidden = myFlags === 0;
  $('flags-link').textContent = `Отмеченные вопросы · ${myFlags}`;
  updateStudyButton();
  show('home');
}

function showTheory() {
  const chosen = chosenTopics();
  $('definitions').innerHTML = currentExam.topics.map((t, i) => !chosen.includes(t.id) ? '' : `
    <h2><span class="mono hint">${String(i + 1).padStart(2, '0')}</span>${esc(t.title)}</h2>
    ${t.definitions.length === 0
      ? '<p class="hint">Определений по этой теме пока нет.</p>'
      : t.definitions.map((d) => `
        <div class="card">
          <b>${esc(d.term)}</b>
          <p>${esc(d.text)}</p>
          ${d.source ? `<small class="hint">${esc(d.source)}</small>` : ''}
        </div>`).join('')}`).join('');
  show('theory');
  window.scrollTo(0, 0);
}

function chosenTopics() {
  return [...$('topics').querySelectorAll('input:checked')].map((i) => i.value);
}

function updateStudyButton() {
  const none = chosenTopics().length === 0;
  $('study').disabled = none;
  $('quiz-from-home').disabled = none;
  const n = chosenTopics().length;
  $('chosen-count').textContent = n ? `Выбрано: ${n}` : 'Отметь одну или несколько';
}

// Перемешивает список (алгоритм Фишера — Йетса): каждый порядок одинаково вероятен.
function shuffle(list) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

const mistakeCount = (topicId) => mistakes.filter((id) => id.startsWith(topicId + ':')).length;

// Находит вопрос по id вида «t7:79» (тема t7, вопрос №79 в её списке).
function findQuestion(id) {
  const [topicId, n] = id.split(':');
  const topic = currentExam.topics.find((t) => t.id === topicId);
  return topic && topic.questions[Number(n)];
}

function startReview() {
  const pool = mistakes.map((id) => ({ id, q: findQuestion(id) })).filter((it) => it.q);
  if (pool.length === 0) return alert('Ошибок нет');
  runTest(pool, { review: true });
}

function startExam() {
  const pool = currentExam.topics
    .flatMap((t) => t.questions.map((q, n) => ({ id: `${t.id}:${n}`, q })));
  runTest(pool, { exam: true });
  const deadline = Date.now() + EXAM_MINUTES * 60 * 1000;
  clearInterval(timerId);
  const tick = () => {
    const left = Math.max(0, deadline - Date.now());
    const m = Math.floor(left / 60000), sec = Math.floor(left / 1000) % 60;
    $('timer').textContent = ` · ${m}:${String(sec).padStart(2, '0')}`;
    $('timer').classList.toggle('low', left < 5 * 60 * 1000);
    if (left === 0) finishExam(); // время вышло — неотвеченные считаются ошибками
  };
  tick();
  timerId = setInterval(tick, 1000);
}

// Битовая маска «какие вопросы темы уже встречались».
function decodeBits(str, size) {
  const bytes = new Uint8Array(Math.ceil(size / 8));
  const raw = atob(str || '');
  for (let i = 0; i < raw.length && i < bytes.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
const encodeBits = (bytes) => btoa(String.fromCharCode(...bytes));
const countBits = (bytes) => bytes.reduce((sum, b) => {
  let c = 0;
  for (let x = b; x; x &= x - 1) c++;
  return sum + c;
}, 0);

function topicStats(t) {
  const p = progress[t.id] || { seen: '', ok: 0, all: 0 };
  return { seen: countBits(decodeBits(p.seen, t.questions.length)), ok: p.ok, all: p.all };
}

// Отмечает ответ на вопрос (id вида «t7:79») в прогрессе темы.
function track(id, ok) {
  const [topicId, n] = id.split(':');
  const topic = currentExam.topics.find((t) => t.id === topicId);
  if (!topic) return;
  const p = (progress[topicId] ||= { seen: '', ok: 0, all: 0 });
  const bytes = decodeBits(p.seen, topic.questions.length);
  bytes[Number(n) >> 3] |= 1 << (Number(n) & 7);
  p.seen = encodeBits(bytes);
  p.all++;
  if (ok) p.ok++;
}

function saveProgress() {
  storage.set('progress', JSON.stringify(progress)).catch((err) =>
    alert('Не удалось сохранить прогресс: ' + err));
}

// «Неверный ответ?»: отметить вопрос или снять отметку.
function toggleFlag(id) {
  flags = flags.includes(id) ? flags.filter((x) => x !== id) : [...flags, id];
  haptic('select');
  storage.set('flags', JSON.stringify(flags)).catch((err) =>
    alert('Не удалось сохранить отметку: ' + err));
}

function paintFlag(btn, id) {
  const on = flags.includes(id);
  btn.classList.toggle('on', on);
  btn.textContent = on ? 'Отмечено как сомнительный · убрать' : 'Неверный ответ?';
}

function showFlagged() {
  const items = flags.map((id) => ({ id, q: findQuestion(id) })).filter((it) => it.q);
  $('flagged-list').innerHTML = items.length === 0
    ? '<p class="hint">Пока ничего не отмечено</p>'
    : items.map(({ id, q }) => `<div class="review-item">
      <p>${esc(q.text)}</p>
      <div class="correct">В приложении верно: ${esc(q.options[q.answer])}</div>
      <button class="link flag on" data-id="${id}">Убрать отметку</button>
    </div>`).join('');
  show('flagged');
  window.scrollTo(0, 0);
}

// Поиск: без учёта регистра и разницы «е/ё».
const norm = (s) => s.toLowerCase().replace(/ё/g, 'е');
const SEARCH_LIMIT = 50;
let searchIndex, searchIndexExam;

// Подсвечивает найденное. Если после приведения длина строки изменилась, просто выводим текст без подсветки.
function highlight(text, query) {
  const low = norm(text);
  if (low.length !== text.length) return esc(text);
  let html = '', from = 0, at;
  while ((at = low.indexOf(query, from)) !== -1) {
    html += esc(text.slice(from, at)) + '<mark>' + esc(text.slice(at, at + query.length)) + '</mark>';
    from = at + query.length;
  }
  return html + esc(text.slice(from));
}

function runSearch() {
  const query = norm($('search-input').value.trim());
  if (query.length < 2) {
    $('search-hint').textContent = 'Ищет в вопросах и правильных ответах';
    $('search-results').innerHTML = '';
    return;
  }
  const found = searchIndex.filter((it) => it.hay.includes(query));
  $('search-hint').textContent = found.length === 0 ? 'Ничего не найдено'
    : `${found.length} ${plural(found.length, ['вопрос', 'вопроса', 'вопросов'])}` +
      (found.length > SEARCH_LIMIT ? `, показаны первые ${SEARCH_LIMIT}` : '');
  $('search-results').innerHTML = found.slice(0, SEARCH_LIMIT).map(({ t, q }) => `
    <div class="review-item">
      <p>${highlight(q.text, query)}</p>
      <div class="correct">Верно: ${highlight(q.options[q.answer], query)}</div>
      <div class="topic-name">${esc(t.title)}</div>
    </div>`).join('');
}

function showSearch() {
  if (searchIndexExam !== currentExam) {
    searchIndexExam = currentExam;
    searchIndex = currentExam.topics.flatMap((t) => t.questions.map((q) => ({
      t, q, hay: norm(q.text + '\n' + q.options[q.answer]),
    })));
  }
  show('search');
  window.scrollTo(0, 0);
  $('search-input').focus();
  runSearch();
}

// Итог экзамена: считаем верные, обновляем список ошибок одним сохранением.
function finishExam() {
  clearInterval(timerId);
  test.items.forEach(({ id, q }, k) => {
    const ok = test.picks[k] === q.answer;
    test.results[k] = ok;
    if (ok) test.correct++;
    // Неотвеченные (время вышло) портят счёт, но не идут ни в ошибки, ни в «пройдено».
    if (test.picks[k] === undefined) return;
    mistakes = ok ? mistakes.filter((x) => x !== id) : [...new Set([...mistakes, id])];
    track(id, ok);
  });
  saveMistakes();
  saveProgress();
  showResult();
}

function saveMistakes() {
  // shortcut: в CloudStorage одно значение до 4096 символов (~400 ошибок); если упрёмся — делить на несколько ключей.
  storage.set('mistakes', JSON.stringify(mistakes)).catch((err) =>
    alert('Не удалось сохранить ошибки: ' + err));
}

function startTest() {
  // shortcut: id вопроса = тема + его номер в списке; если менять порядок вопросов в content.json, старые ошибки собьются.
  const pool = currentExam.topics
    .filter((t) => chosenTopics().includes(t.id))
    .flatMap((t) => t.questions.map((q, n) => ({ id: `${t.id}:${n}`, q })));
  if (pool.length === 0) return alert('В выбранных темах пока нет вопросов.');
  runTest(pool);
}

function runTest(pool, { review = false, exam = false } = {}) {
  test = {
    items: shuffle(pool).slice(0, exam ? EXAM_SIZE : TEST_SIZE),
    i: 0, correct: 0, results: [], picks: [], review, exam,
  };
  $('timer').textContent = '';
  $('quiz-strip').classList.toggle('dense', exam);
  showQuestion();
  show('quiz');
}

// Тест-полоска: по делению на вопрос — зелёное (верно), красное (ошибка), голубое (текущий).
function renderStrip(el) {
  el.innerHTML = test.items.map((_, k) => {
    const r = test.results[k];
    const cls = r === true ? 'ok' : r === false ? 'bad'
      : k === test.i ? 'now' : test.picks[k] !== undefined ? 'done' : '';
    return `<i class="${cls}"></i>`;
  }).join('');
}

function showQuestion() {
  const { q } = test.items[test.i];
  $('progress').textContent = `${test.i + 1} / ${test.items.length}`;
  if (!reduceMotion) {
    $('quiz-body').animate(
      [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }],
      { duration: 300, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
  }
  renderStrip($('quiz-strip'));
  $('question').textContent = q.text;
  // Варианты перемешиваются, но каждая кнопка помнит свой исходный номер (data-n).
  $('options').innerHTML = shuffle(q.options.map((_, n) => n))
    .map((n) => `<button class="option" data-n="${n}"><span>${esc(q.options[n])}</span></button>`).join('');
  $('flag').hidden = true;
  $('next').hidden = !test.exam; // в экзамене кнопка видна сразу, но активна после выбора
  $('next').disabled = test.exam;
  $('next').textContent = test.i + 1 < test.items.length ? 'Дальше' : 'Завершить';
  window.scrollTo(0, 0);
}

function answer(btn) {
  if (test.exam) {
    // В экзамене ответ не показывается: только отмечаем выбор, его можно поменять до «Дальше».
    for (const b of $('options').children) b.classList.toggle('picked', b === btn);
    test.picks[test.i] = Number(btn.dataset.n);
    haptic('select');
    $('next').disabled = false;
    renderStrip($('quiz-strip'));
    return;
  }
  const { id, q } = test.items[test.i];
  const ok = Number(btn.dataset.n) === q.answer;
  for (const b of $('options').children) {
    b.disabled = true;
    if (Number(b.dataset.n) === q.answer) {
      b.classList.add('right');
      b.insertAdjacentHTML('beforeend', ICON_OK);
    }
  }
  if (!ok) {
    btn.classList.add('wrong');
    btn.insertAdjacentHTML('beforeend', ICON_BAD);
  }
  if (ok) test.correct++;
  test.results[test.i] = ok;
  track(id, ok);
  saveProgress();
  haptic(ok ? 'success' : 'error');
  renderStrip($('quiz-strip'));

  // Верный ответ убирает вопрос из ошибок, неверный — добавляет.
  mistakes = ok ? mistakes.filter((x) => x !== id) : [...new Set([...mistakes, id])];
  saveMistakes();

  $('next').textContent = test.i + 1 < test.items.length ? 'Дальше' : 'Результат';
  $('next').hidden = false;
  $('flag').hidden = false;
  paintFlag($('flag'), id);
}

// Разбор ошибок экзамена: вопрос, твой ответ, верный ответ.
function examReview() {
  const wrong = test.items.filter((_, k) => !test.results[k]);
  if (wrong.length === 0) return '';
  return '<h2>Разбор ошибок</h2>' + wrong.map(({ id, q }) => {
    const pick = test.picks[test.items.findIndex((it) => it.q === q)];
    const on = flags.includes(id);
    return `<div class="review-item">
      <p>${esc(q.text)}</p>
      <div class="yours">Твой ответ: ${pick === undefined ? 'нет ответа' : esc(q.options[pick])}</div>
      <div class="correct">Верно: ${esc(q.options[q.answer])}</div>
      <button class="link flag${on ? ' on' : ''}" data-id="${id}">${on ? 'Отмечено как сомнительный · убрать' : 'Неверный ответ?'}</button>
    </div>`;
  }).join('');
}

// Реакция на результат: заголовок, подпись, эффект и вибрация. Пороги — доля верных ответов.
const REACTIONS = [
  { min: 1, title: 'Идеально', sub: 'Ни одной ошибки. Так и на аккредитации', effect: 'confetti', haptic: 'success' },
  { min: 0.9, title: 'Молодец', sub: 'Почти без ошибок, осталось чуть-чуть', effect: 'confetti', haptic: 'success' },
  { min: 0.7, title: 'Неплохо', sub: 'Проходной есть, но ошибки разбери', effect: 'pop', haptic: 'success' },
  { min: 0.5, title: 'Слабовато', sub: 'До проходных 70% не хватает', effect: 'pop', haptic: 'warning' },
  { min: 0.3, title: 'Это ужасно', sub: 'Открывай учебник и повтори ошибки', effect: 'shake', haptic: 'error' },
  { min: 0, title: 'Ты реально тупой?', sub: 'Шучу. Но учебник нужен срочно', effect: 'shake', haptic: 'error' },
];

function showReaction(correct, n) {
  const r = REACTIONS.find((x) => correct / n >= x.min);
  $('reaction').textContent = r.title;
  $('reaction-sub').textContent = r.sub;
  const delay = reduceMotion ? 0 : 900; // ждём, пока заполнится кольцо
  const texts = [$('reaction'), $('reaction-sub')];
  if (!reduceMotion) texts.forEach((el) => { el.style.opacity = 0; }); // прячем до конца кольца
  setTimeout(() => {
    haptic(r.haptic);
    if (reduceMotion) return;
    const ease = 'cubic-bezier(0.22, 1, 0.36, 1)';
    texts.forEach((el, k) => {
      el.style.opacity = '';
      el.animate([{ opacity: 0, transform: 'scale(0.92)' }, { opacity: 1, transform: 'none' }],
        { duration: 400, delay: k * 120, easing: ease, fill: 'backwards' });
    });
    if (r.effect === 'confetti') confetti();
    if (r.effect === 'shake') {
      document.querySelector('.ring').animate(
        [{ transform: 'none' }, { transform: 'translateX(-6px)' }, { transform: 'translateX(6px)' },
          { transform: 'translateX(-4px)' }, { transform: 'translateX(4px)' }, { transform: 'none' }],
        { duration: 400, easing: 'ease-out' });
    }
  }, delay);
}

function confetti() {
  const box = document.createElement('div');
  box.className = 'confetti';
  document.querySelector('.ring').append(box);
  const colors = ['var(--sky)', 'var(--pos)', 'var(--ink)'];
  for (let k = 0; k < 28; k++) {
    const piece = document.createElement('i');
    piece.style.background = colors[k % colors.length];
    box.append(piece);
    const angle = Math.random() * Math.PI * 2, dist = 70 + Math.random() * 110;
    const x = Math.cos(angle) * dist, y = Math.sin(angle) * dist;
    piece.animate([
      { transform: 'translate(0, 0) rotate(0deg)', opacity: 1 },
      { transform: `translate(${x}px, ${y + 40}px) rotate(${Math.random() * 540 - 270}deg)`, opacity: 0 },
    ], { duration: 900 + Math.random() * 500, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' });
  }
  setTimeout(() => box.remove(), 1600);
}

// Кольцо результата: заполняется до доли верных ответов, число «набегает» от 0.
function drawRing(correct, n) {
  const fill = $('ring-fill');
  const len = 2 * Math.PI * 52;
  const pass = correct / n >= EXAM_PASS;
  fill.classList.toggle('pass', pass);
  fill.classList.toggle('fail', !pass);
  fill.style.strokeDasharray = len;
  fill.style.transition = 'none';
  fill.style.strokeDashoffset = len;
  fill.getBoundingClientRect(); // применить начальное положение до анимации
  fill.style.transition = '';
  fill.style.strokeDashoffset = len * (1 - correct / n);

  const t0 = performance.now(), dur = reduceMotion ? 0 : 900;
  const step = (now) => {
    const p = dur ? Math.min(1, (now - t0) / dur) : 1;
    const eased = 1 - Math.pow(1 - p, 3);
    $('score').innerHTML = `${Math.round(correct * eased)}<span>/${n}</span>`;
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function showResult() {
  const old = $('verdict');
  if (old) old.remove();
  const n = test.items.length;
  const wrong = test.items.filter((_, k) => test.results[k] === false && (!test.exam || test.picks[k] !== undefined)).length;
  $('result-kind').textContent = test.exam ? 'Пробная аккредитация' : test.review ? 'Работа над ошибками' : 'Тест';
  $('score-label').textContent = `${plural(test.correct, ['верный ответ', 'верных ответа', 'верных ответов'])} из ${n}`;
  $('result-strip').classList.toggle('dense', test.exam);
  renderStrip($('result-strip'));
  // Деления появляются по очереди (за ~0,9 с на всю полоску).
  [...$('result-strip').children].forEach((seg, k) => { seg.style.animationDelay = `${(k * 900) / n}ms`; });
  $('review-list').innerHTML = test.exam ? examReview() : '';
  $('result-note').textContent = wrong
    ? `${wrong} ${plural(wrong, ['ошибка сохранена', 'ошибки сохранены', 'ошибок сохранено'])}, ${wrong === 1 ? 'её' : 'их'} можно повторить в разделе «Ошибки»`
    : 'Без ошибок';
  if (test.exam) {
    const pct = Math.round((test.correct / n) * 100);
    const pass = test.correct / n >= EXAM_PASS;
    $('score-label').insertAdjacentHTML('afterend',
      `<p class="verdict ${pass ? 'pass' : 'fail'}" id="verdict">${pct}% · ${pass ? 'Сдано' : 'Не сдано'}, нужно ${EXAM_PASS * 100}%</p>`);
  }
  show('result');
  window.scrollTo(0, 0);
  drawRing(test.correct, n); // после show: у скрытого экрана анимация не идёт
  showReaction(test.correct, n);
}

async function start() {
  // no-cache: всегда сверяться с сайтом, чтобы новые вопросы появлялись сразу после обновления.
  content = await (await fetch('data/content.json', { cache: 'no-cache' })).json();

  fillSelect($('specialty'), content.specialties, 'Выбери специальность');
  $('specialty').onchange = () => {
    const spec = content.specialties.find((s) => s.id === $('specialty').value);
    fillSelect($('exam'), spec ? spec.exams : [], 'Выбери экзамен');
  };
  $('exam').innerHTML = '<option value="">Сначала специальность</option>';

  $('register').onsubmit = async (e) => {
    e.preventDefault(); // не перезагружать страницу
    const profile = {
      specialty: $('specialty').value,
      exam: $('exam').value,
    };
    try {
      await storage.set('profile', JSON.stringify(profile));
      showHome(profile);
    } catch (err) {
      alert('Не удалось сохранить, попробуй ещё раз: ' + err);
    }
  };

  $('edit').onclick = () => {
    // Подставляем сохранённый профиль, чтобы не выбирать всё заново.
    $('specialty').value = profile.specialty;
    $('specialty').onchange();
    $('exam').value = profile.exam;
    show('register');
  };

  // Выбор тем сохраняется сразу при каждом нажатии на галочку.
  $('topics').onchange = () => {
    haptic('select');
    updateStudyButton();
    storage.set('topics', JSON.stringify(chosenTopics())).catch((err) =>
      alert('Не удалось сохранить выбор тем: ' + err));
  };

  $('study').onclick = showTheory;
  $('back').onclick = () => showHome(profile);
  $('to-tests').onclick = startTest;
  $('quiz-from-home').onclick = startTest;
  $('again').onclick = () => (test.exam ? startExam() : test.review ? startReview() : startTest());
  $('exam-start').onclick = startExam;
  $('flag').onclick = () => {
    const { id } = test.items[test.i];
    toggleFlag(id);
    paintFlag($('flag'), id);
  };
  // Кнопки в разборе экзамена.
  $('review-list').onclick = (e) => {
    const btn = e.target.closest('.flag');
    if (!btn) return;
    toggleFlag(btn.dataset.id);
    paintFlag(btn, btn.dataset.id);
  };
  $('flags-link').onclick = showFlagged;
  $('search-open').onclick = showSearch;
  $('search-back').onclick = () => showHome(profile);
  $('search-input').oninput = runSearch;
  $('flagged-back').onclick = () => showHome(profile);
  $('flagged-list').onclick = (e) => {
    const btn = e.target.closest('.flag');
    if (!btn) return;
    toggleFlag(btn.dataset.id);
    showFlagged();
  };
  $('review').onclick = startReview;
  $('quit').onclick = async () => {
    if (test.exam && !(await ask('Закончить пробную аккредитацию? Результат не сохранится.'))) return;
    clearInterval(timerId);
    showHome(profile);
  };
  $('result-home').onclick = () => showHome(profile);
  $('options').onclick = (e) => {
    const btn = e.target.closest('.option');
    if (btn && !btn.disabled) answer(btn);
  };
  $('next').onclick = () => {
    test.i++;
    if (test.i < test.items.length) showQuestion();
    else if (test.exam) finishExam();
    else showResult();
  };

  mistakes = JSON.parse((await storage.get('mistakes')) || '[]');
  progress = JSON.parse((await storage.get('progress')) || '{}');
  flags = JSON.parse((await storage.get('flags')) || '[]');
  const saved = await storage.get('profile');
  const p = saved && JSON.parse(saved);
  const spec = p && content.specialties.find((s) => s.id === p.specialty);
  // Профиль ссылается на специальность или экзамен, которых нет в файле, — просим выбрать заново.
  if (spec && spec.exams.some((e) => e.id === p.exam)) showHome(p);
  else show('register');
}

start().catch((err) => {
  document.body.textContent = 'Ошибка загрузки: ' + err;
});
