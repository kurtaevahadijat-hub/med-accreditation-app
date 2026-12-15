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
  for (const id of ['register', 'home', 'theory', 'quiz', 'result']) $(id).hidden = id !== screenId;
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
  $('summary').textContent = `${spec ? spec.title : '?'} · ${p.course} курс`;
  $('exam-title').textContent = exam ? exam.title : '?';
  const total = exam ? exam.topics.reduce((sum, t) => sum + t.questions.length, 0) : 0;
  const nTopics = exam ? exam.topics.length : 0;
  $('stats').textContent =
    `${total} ${plural(total, ['вопрос', 'вопроса', 'вопросов'])} · ${nTopics} ${plural(nTopics, ['тема', 'темы', 'тем'])}`;

  const chosen = JSON.parse((await storage.get('topics')) || '[]');
  $('topics').innerHTML = (exam ? exam.topics : []).map((t, i) => {
    const errs = mistakeCount(t.id);
    return `
    <label class="topic">
      <span class="num mono">${String(i + 1).padStart(2, '0')}</span>
      <span class="title">${esc(t.title)}</span>
      ${errs ? `<span class="errors mono">${errs} ${plural(errs, ['ошибка', 'ошибки', 'ошибок'])}</span>` : ''}
      <input type="checkbox" value="${t.id}" ${chosen.includes(t.id) ? 'checked' : ''} aria-label="${esc(t.title)}">
    </label>`;
  }).join('');
  $('review').textContent = mistakes.length ? `Ошибки · ${mistakes.length}` : 'Ошибки';
  $('review').disabled = mistakes.length === 0;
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

// Итог экзамена: считаем верные, обновляем список ошибок одним сохранением.
function finishExam() {
  clearInterval(timerId);
  test.items.forEach(({ id, q }, k) => {
    const ok = test.picks[k] === q.answer;
    test.results[k] = ok;
    if (ok) test.correct++;
    mistakes = ok ? mistakes.filter((x) => x !== id) : [...new Set([...mistakes, id])];
  });
  saveMistakes();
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
  renderStrip($('quiz-strip'));
  $('question').textContent = q.text;
  // Варианты перемешиваются, но каждая кнопка помнит свой исходный номер (data-n).
  $('options').innerHTML = shuffle(q.options.map((_, n) => n))
    .map((n) => `<button class="option" data-n="${n}"><span>${esc(q.options[n])}</span></button>`).join('');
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
  renderStrip($('quiz-strip'));

  // Верный ответ убирает вопрос из ошибок, неверный — добавляет.
  mistakes = ok ? mistakes.filter((x) => x !== id) : [...new Set([...mistakes, id])];
  saveMistakes();

  $('next').textContent = test.i + 1 < test.items.length ? 'Дальше' : 'Результат';
  $('next').hidden = false;
}

// Разбор ошибок экзамена: вопрос, твой ответ, верный ответ.
function examReview() {
  const wrong = test.items.filter((_, k) => !test.results[k]);
  if (wrong.length === 0) return '';
  return '<h2>Разбор ошибок</h2>' + wrong.map(({ q }) => {
    const pick = test.picks[test.items.findIndex((it) => it.q === q)];
    return `<div class="review-item">
      <p>${esc(q.text)}</p>
      <div class="yours">Твой ответ: ${pick === undefined ? 'нет ответа' : esc(q.options[pick])}</div>
      <div class="correct">Верно: ${esc(q.options[q.answer])}</div>
    </div>`;
  }).join('');
}

function showResult() {
  const old = $('verdict');
  if (old) old.remove();
  const n = test.items.length, wrong = n - test.correct;
  $('result-kind').textContent = test.exam ? 'Пробная аккредитация' : test.review ? 'Работа над ошибками' : 'Тест';
  $('score').innerHTML = `${test.correct}<span>/${n}</span>`;
  $('score-label').textContent = `${plural(test.correct, ['верный ответ', 'верных ответа', 'верных ответов'])} из ${n}`;
  $('result-strip').classList.toggle('dense', test.exam);
  renderStrip($('result-strip'));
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
}

async function start() {
  content = await (await fetch('data/content.json')).json();

  fillSelect($('specialty'), content.specialties, 'Выбери специальность');
  $('specialty').onchange = () => {
    const spec = content.specialties.find((s) => s.id === $('specialty').value);
    fillSelect($('exam'), spec ? spec.exams : [], 'Выбери экзамен');
  };
  $('exam').innerHTML = '<option value="">Сначала специальность</option>';
  $('course').innerHTML += content.courses
    .map((c) => `<option value="${c}">${c} курс</option>`).join('');

  $('register').onsubmit = async (e) => {
    e.preventDefault(); // не перезагружать страницу
    const profile = {
      specialty: $('specialty').value,
      exam: $('exam').value,
      course: Number($('course').value),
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
    $('course').value = profile.course;
    show('register');
  };

  // Выбор тем сохраняется сразу при каждом нажатии на галочку.
  $('topics').onchange = () => {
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
  const saved = await storage.get('profile');
  if (saved) showHome(JSON.parse(saved));
  else show('register');
}

start().catch((err) => {
  document.body.textContent = 'Ошибка загрузки: ' + err;
});
