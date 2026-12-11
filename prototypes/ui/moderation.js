"use strict";

const reportReasons = {
  harassment: "Травля или угрозы",
  privacy: "Раскрытие личных данных",
  rights: "Использование материала без разрешения",
  irrelevant_tag: "Нерелевантный хэштег",
  other: "Другая причина",
};
const demoReports = [
  { id: 1, postId: 0, reason: "irrelevant_tag", note: "Хэштег #созвон сбивает с толку при поиске рабочих мемов.", date: "11 декабря, 14:20" },
  { id: 2, postId: 4, reason: "rights", note: "Проверьте источник фотографии.", date: "11 декабря, 15:05" },
  { id: 3, postId: 90, reason: "other", note: "", date: "11 декабря, 15:48" },
];
const demoRights = {
  0: ["scikit-image · Chelsea", "Демонстрационный материал из набора scikit-image"],
  4: ["scikit-image · Rocket", "Фотография NASA из демонстрационного набора"],
};
const hiddenMemes = new Set();
let demoRole = "moderator";
let selectedReport = 1;
let queueState = "ready";
let nextReportId = 4;
let reportFailure = false;
let queueTimer;

function publicMeme(meme) {
  return Boolean(meme && !hiddenMemes.has(meme.id));
}

function activeTags(meme) {
  return [meme?.hash, meme?.id === 0 && !meme.extraTagRemoved ? "кот" : null].filter(Boolean);
}

function reportButton(meme, compact = false) {
  const label = compact ? 'aria-label="Пожаловаться: ' + esc(meme.caption) + '" title="Пожаловаться"' : "";
  const flag = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4m0 1c5-4 9 4 14 0v10c-5 4-9-4-14 0"/></svg>';
  return `<button type="button" class="${compact ? "report-card-button" : "text-btn report-link"}" data-report="${meme.id}" ${label}>${compact ? flag : "Пожаловаться"}</button>`;
}

function startReport(meme) {
  if (!publicMeme(meme)) return;
  if (demoRole === "guest") {
    openDialog("Войдите, чтобы пожаловаться", `<p class="mod-muted">После входа откроется форма жалобы на этот мем.</p>
      <div class="mod-actions"><button class="secondary" data-close>Отмена</button><button class="publish" id="demo-sign-in">Войти</button></div>`);
    $("#demo-sign-in").onclick = () => {
      demoRole = "member";
      syncModerationTools();
      reportForm(meme, true);
    };
    return;
  }
  reportForm(meme);
}

function reportForm(meme, alreadyOpen = false) {
  const body = `<p class="report-context">${esc(meme.caption)}</p>
    <form id="report-form" class="mod-form">
      <fieldset><legend>Причина жалобы <span class="mod-muted">· обязательно</span></legend>
        ${Object.entries(reportReasons).map(([key, label]) =>
          `<label class="mod-option"><input type="radio" name="reason" value="${key}" required><span>${label}</span></label>`).join("")}
      </fieldset>
      <label>Пояснение <span class="mod-muted">(необязательно)</span>
        <textarea name="note" rows="3" placeholder="Что стоит проверить?"></textarea>
      </label>
      <div class="mod-actions"><button type="button" class="secondary" data-close>Отмена</button><button class="publish">Отправить жалобу</button></div>
    </form>`;
  if (alreadyOpen) {
    $("#modalTitle").textContent = "Пожаловаться на мем";
    $("#demo-sign-in").closest(".mod-actions").remove();
    $("#dialogBody .mod-muted").outerHTML = body;
  } else {
    openDialog("Пожаловаться на мем", body);
  }
  $("#modalTitle").tabIndex = -1;
  $("#modalTitle").focus();
  const form = $("#report-form");
  const status = document.createElement("p");
  status.className = "mod-feedback";
  status.setAttribute("role", "status");
  form.querySelector(".mod-actions").before(status);
  const submit = form.querySelector(".publish");
  let report;
  form.onsubmit = event => {
    event.preventDefault();
    if (submit.disabled) return;
    if (!report) {
      const fields = new FormData(form);
      report = { id: nextReportId++, postId: meme.id, reason: fields.get("reason"), note: fields.get("note").trim(), date: "Только что" };
    }
    form.querySelector("fieldset").disabled = true;
    form.elements.note.readOnly = true;
    submit.disabled = true;
    status.textContent = "Отправляем жалобу…";
    window.setTimeout(() => {
      if (!dialog.open || !form.isConnected) return;
      if (!publicMeme(meme)) {
        status.textContent = "Публикация больше недоступна.";
        return;
      }
      if (!demoReports.includes(report)) demoReports.push(report);
      if (reportFailure) {
        reportFailure = false;
        syncModerationTools();
        status.textContent = "Ответ не получен. Повторите отправку: обращение останется в одном экземпляре.";
        submit.disabled = false;
        submit.textContent = "Повторить отправку";
        submit.focus();
        return;
      }
      $("#modalTitle").textContent = "Жалоба отправлена";
      $("#dialogBody > .report-context").remove();
      form.outerHTML = `<p class="mod-muted" role="status">Обращение принято. Видимость мема определяется после рассмотрения.</p>
        <div class="mod-actions"><button class="publish" data-close>Готово</button></div>`;
      $("#modalTitle").focus();
    }, 350);
  };
}

function moderationPage() {
  heading("Модерация");
  renderModerationQueue();
}

function syncModerationTools() {
  window.dispatchEvent(new Event("moderation-tools-change"));
}

const moderationTools = {
  getState: () => ({ role: demoRole, queue: queueState, failure: reportFailure }),
  setRole(role) {
    demoRole = role;
    if (page === "moderation") renderModerationQueue();
  },
  setQueue(queue) {
    clearTimeout(queueTimer);
    queueState = queue;
    if (page === "moderation") renderQueueContent();
  },
  setFailure(failure) { reportFailure = failure; },
};
window.moderationTools = moderationTools;

function renderModerationQueue() {
  if (demoRole !== "moderator") {
    screenArea.innerHTML = `<div class="mod-state" role="status"><h2>${demoRole === "guest" ? "Требуется вход" : "Доступ ограничен"}</h2>
      <p>Очередь жалоб доступна модераторам.</p></div>`;
    return;
  }
  screenArea.innerHTML = '<div class="mod-queue"><h2 id="queue-title" tabindex="-1">Очередь жалоб</h2><div id="queue-content"></div></div>';
  renderQueueContent();
}

function renderQueueContent() {
  const content = $("#queue-content");
  if (!content) return;
  if (queueState === "loading") {
    content.innerHTML = '<div class="mod-state" role="status"><span class="mod-spinner" aria-hidden="true"></span><h2>Загружаем жалобы</h2></div>';
    return;
  }
  if (queueState === "error") {
    content.innerHTML = '<div class="mod-state"><h2 role="alert">Не удалось загрузить жалобы</h2><p>Повторите запрос, чтобы вернуться к очереди.</p><button class="secondary" id="queue-retry">Повторить</button></div>';
    $("#queue-retry").onclick = () => {
      queueState = "loading";
      syncModerationTools();
      $("#queue-title").focus();
      renderQueueContent();
      clearTimeout(queueTimer);
      queueTimer = setTimeout(() => {
        if (queueState !== "loading") return;
        queueState = "ready";
        syncModerationTools();
        renderQueueContent();
      }, 650);
    };
    return;
  }
  if (queueState === "empty" || demoReports.length === 0) {
    content.innerHTML = '<div class="mod-state" role="status"><h2>Открытых жалоб нет</h2><p>Новые обращения появятся здесь.</p></div>';
    return;
  }
  const active = demoReports.find(report => report.id === selectedReport);
  content.innerHTML = `<div class="mod-layout">
    <section class="mod-list" aria-labelledby="queue-list-title">
      <h3 id="queue-list-title">${plural(demoReports.length, "открытое обращение", "открытых обращения", "открытых обращений")}</h3>
      <ul>${demoReports.map(report => {
        const meme = findMeme(report.postId);
        return `<li><button class="mod-list-item" data-review="${report.id}" ${report === active ? 'aria-pressed="true"' : 'aria-pressed="false"'}>
          <small>${report.date} · №${report.id}</small><strong>${reportReasons[report.reason]}</strong>
          <span>${esc(meme?.caption ?? "Публикация удалена")}</span></button></li>`;
      }).join("")}</ul>
    </section>
    <section class="mod-review" aria-label="Разбор жалобы">${active ? reviewMarkup(active) : '<div class="mod-state"><h2>Выберите обращение</h2><p>Здесь откроются публикация и сведения о жалобе.</p></div>'}</section>
  </div>`;
  if (active) bindDecision(active);
}

function reviewMarkup(report) {
  const meme = findMeme(report.postId);
  const visible = publicMeme(meme);
  const tags = activeTags(meme);
  const [source, basis] = demoRights[report.postId] ?? ["Не указан", "Не указано"];
  return `<header class="mod-review-head"><small>Обращение №${report.id} · ${report.date}</small>
    <h2 id="review-title" tabindex="-1">${reportReasons[report.reason]}</h2>
    <p>${esc(report.note || "Пояснение отсутствует.")}</p></header>
    <div class="mod-post">
      <div class="mod-image">${meme ? art(meme) : '<p>Изображение недоступно</p>'}</div>
      <dl>
        <dt>Публикация</dt><dd>${esc(meme?.description ?? meme?.caption ?? "Удалена автором")}</dd>
        <dt>Видимость</dt><dd>${visible ? "Видна пользователям" : meme ? "Скрыта модератором" : "Удалена автором"}</dd>
        ${meme ? `<dt>Автор</dt><dd>@${esc(meme.author)}</dd><dt>Категория</dt><dd>${esc(meme.tag)}</dd>
          <dt>Источник</dt><dd>${esc(source)}</dd><dt>Основание использования</dt><dd>${esc(basis)}</dd>
          <dt>Активные хэштеги</dt><dd>${tags.map(tag => `<span class="mod-tag">#${esc(tag)}</span>`).join("") || "Нет"}</dd>` : ""}
      </dl>
    </div>
    <form class="mod-form mod-decision" id="decision-form">
      <fieldset><legend>Решение модератора</legend>
        <label class="mod-option"><input type="radio" name="decision" value="keep" required><span>${visible ? "Оставить публикацию" : "Закрыть без изменения видимости"}</span></label>
        ${tags.length ? '<label class="mod-option"><input type="radio" name="decision" value="remove_tag"><span>Снять нерелевантный тег</span></label>' : ""}
        ${visible ? '<label class="mod-option"><input type="radio" name="decision" value="hide"><span>Скрыть публикацию</span></label>' : ""}
      </fieldset>
      ${tags.length ? `<label id="decision-tag" hidden>Какой тег снять<select name="tag" disabled><option value="">Выберите тег</option>${tags.map(tag => `<option value="${esc(tag)}">#${esc(tag)}</option>`).join("")}</select></label>` : ""}
      <div class="mod-actions"><button class="publish">Проверить решение</button></div>
    </form>`;
}

function bindDecision(report) {
  const form = $("#decision-form");
  const tag = form.elements.tag;
  if (tag) {
    form.onchange = () => {
      const removing = form.elements.decision.value === "remove_tag";
      $("#decision-tag").hidden = !removing;
      tag.disabled = !removing;
      tag.required = removing;
    };
  }
  form.onsubmit = event => {
    event.preventDefault();
    const fields = new FormData(form);
    const decision = fields.get("decision");
    const effects = {
      keep: "Обращение закроется. Текущая видимость и теги сохранятся.",
      remove_tag: `Тег #${esc(fields.get("tag"))} исчезнет из карточки и поиска по этому тегу. Остальные теги и текущая видимость сохранятся.`,
      hide: "Мем исчезнет из ленты, поиска, профиля и коллекций. Прямая ссылка покажет, что публикация недоступна.",
    };
    openDialog("Подтвердить решение", `<p>${effects[decision]}</p><div class="mod-actions">
      <button class="secondary" data-close>Назад</button><button class="publish" id="apply-decision">Подтвердить</button></div>`);
    $("#apply-decision").onclick = () => {
      if (demoRole !== "moderator" || !demoReports.includes(report)) return;
      if (decision === "hide") hiddenMemes.add(report.postId);
      if (decision === "remove_tag") {
        const meme = findMeme(report.postId);
        if (meme.hash === fields.get("tag")) meme.hash = "";
        else meme.extraTagRemoved = true;
      }
      demoReports.splice(demoReports.indexOf(report), 1);
      selectedReport = demoReports[0]?.id;
      dialog.close();
      renderQueueContent();
      ($("[data-review]") ?? $("#queue-title")).focus();
      notify("Решение принято. Обращение закрыто.");
    };
  };
}

document.addEventListener("click", event => {
  const button = event.target.closest("button");
  if (button?.hasAttribute("data-report")) startReport(findMeme(button.dataset.report));
  if (button?.hasAttribute("data-review") && demoRole === "moderator") {
    selectedReport = Number(button.dataset.review);
    renderQueueContent();
    $("#review-title").focus();
  }
});
