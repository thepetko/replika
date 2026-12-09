import { addActivityInterval, summarizeActivity, VisibleActivityTracker } from './activity-tracker.js?v=45';
import {
  advancePresentation,
  createReviewSession,
  createSession,
  getCurrentTask,
  giveHint,
  goBack,
  rateCurrentTask,
  repeatCurrentTask
} from './learning-engine.js?v=45';
import { parseText, PARSER_VERSION } from './parser.js?v=45';
import { parseScene, SCENE_PARSER_VERSION, validateScene } from './scene-parser.js?v=45';
import { fingerprintScript } from './script-importer.js?v=45';
import { readDocxParagraphs } from './docx-reader.js?v=45';
import {
  advanceScenePresentation, createSceneReviewSession, createSceneSession, getCurrentSceneTask,
  giveSceneHint, goBackScene, rateSceneTask, repeatSceneTask
} from './scene-learning-engine.js?v=45';
import {
  APP_STORAGE_KEY,
  clearAppData,
  createBackup,
  createEmptyAppData,
  loadAppData,
  removeGameData,
  replaceFromBackup,
  saveAppData,
  validateBackup
} from './storage.js?v=45';
import { closeMenusOutside, maskMemorizedText } from './ui-interactions.js?v=45';
import { splitMemorizerLines, splitMemorizerTokens, visiblePrefix, isWordToken, visibleWordHint, memorizerSentenceIds } from './memorizer.js?v=45';
import { estimateMinutes, localDateKey } from './game-plan.js?v=45';
import {
  ensureDailyTarget,
  extendDailyTarget,
  isDailyTargetComplete,
  collapseCastListSections,
  parseScriptDocument,
  scriptEntriesInSection,
  scriptDailyPace,
  scriptOwnSpeeches,
  scriptProgress,
  setScriptFocus,
  setScriptSpeechHiddenById,
  setScriptSpeechLearnedById,
  setScriptSpeechNoteById
} from './script-game.js?v=45';

const byId = id => document.getElementById(id);
const views = {
  games: byId('gamesView'),
  scriptGame: byId('scriptGameView'),
  library: byId('libraryView'),
  progress: byId('progressView'),
  training: byId('trainingView'),
  memorizer: byId('memorizerView')
};

let appData;
let storageHealthy = true;
let currentView = 'games';
let currentRehearsalId = null;
let currentGameId = null;
let visibleScriptSectionId = null;
let editingRehearsalId = null;
let editingType = 'rehearsal';
let activeLibraryTab = 'rehearsal';
let scriptImportState = null;
let selectionMode = false;
const selectedRehearsalIds = new Set();
const revealedScriptSpeechIds = new Set();
let allScriptLinesRevealed = false;
let memorizerSource = null;
let memorizerMode = 'letters';
let memorizerLetterCount = 2;
let memorizerWordPercent = 25;
let memorizerRevealed = new Set();
let memorizerRevealedSentences = new Set();
let memorizerHidden = new Set();
let memorizerRevealedLines = new Set();
let memorizerAllRevealed = false;
let memorizerEditing = true;
let hoveredMemorizerSentence = null;
let focusedMemorizerSentence = null;

function nowIso() {
  return new Date().toISOString();
}

function newId() {
  return globalThis.crypto?.randomUUID?.() ?? `replika-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function normalizeRehearsal(rehearsal) {
  return {
    type: rehearsal.type ?? 'rehearsal',
    id: rehearsal.id,
    title: rehearsal.title || 'Bez názvu',
    play: rehearsal.play ?? '',
    character: rehearsal.character ?? '',
    scene: rehearsal.scene ?? '',
    importFingerprint: rehearsal.importFingerprint ?? '',
    gameId: rehearsal.gameId ?? '',
    text: rehearsal.text ?? '',
    practiceText: rehearsal.practiceText,
    parserVersion: rehearsal.parserVersion ?? null,
    parsed: rehearsal.parsed ?? null,
    session: rehearsal.session ?? null,
    status: rehearsal.status ?? 'draft',
    reviewDueAt: rehearsal.reviewDueAt ?? null,
    reviewCompletedAt: rehearsal.reviewCompletedAt ?? null,
    createdAt: rehearsal.createdAt ?? nowIso(),
    updatedAt: rehearsal.updatedAt ?? nowIso(),
    lastOpenedAt: rehearsal.lastOpenedAt ?? null,
    stats: {
      activeSeconds: rehearsal.stats?.activeSeconds ?? 0,
      completedRuns: rehearsal.stats?.completedRuns ?? 0,
      assistedAttempts: rehearsal.stats?.assistedAttempts ?? 0
    }
  };
}

function normalizeGame(game) {
  const deadline = game.deadline ?? localDateKey();
  const createdAt = game.createdAt ?? nowIso();
  const removedSections = collapseCastListSections(game.script);
  return {
    id: game.id, title: game.title || 'Bez názvu', character: game.character ?? '',
    importFingerprint: game.importFingerprint ?? '', startDate: game.startDate ?? localDateKey(createdAt),
    deadline, daysOff: [...new Set(game.daysOff ?? [])].sort(), focusSectionId: removedSections.has(game.focusSectionId) ? null : game.focusSectionId ?? null,
    script: game.script, dailyTargets: game.dailyTargets ?? {}, createdAt, updatedAt: game.updatedAt ?? nowIso()
  };
}

try {
  appData = loadAppData();
  appData.rehearsals = appData.rehearsals.map(normalizeRehearsal);
  appData.games = (appData.games ?? []).map(normalizeGame);
} catch (error) {
  storageHealthy = false;
  appData = createEmptyAppData();
  queueMicrotask(() => setAppStatus(error.message, true));
}

function currentRehearsal() {
  return appData.rehearsals.find(item => item.id === currentRehearsalId) ?? null;
}

function findRehearsal(id) {
  return appData.rehearsals.find(item => item.id === id) ?? null;
}
function findGame(id) { return appData.games.find(game => game.id === id) ?? null; }

function setLibraryMessage(message = '', isError = false) {
  const element = byId('libraryMessage');
  element.textContent = message;
  element.classList.toggle('error', isError);
}

function setAppStatus(message = '', isError = false) {
  const status = byId('appStatus');
  status.textContent = message;
  status.classList.toggle('error', isError);
}

function persist(message = '') {
  if (!storageHealthy) {
    setAppStatus('Úložisko obsahuje poškodené dáta. Najprv obnov platnú zálohu cez menu.', true);
    return false;
  }
  try {
    appData = saveAppData(appData);
    if (byId('appStatus').classList.contains('error')) setAppStatus();
    if (message) setLibraryMessage(message);
    return true;
  } catch (error) {
    setAppStatus(`Dáta sa nepodarilo uložiť: ${error.message} Exportuj zálohu cez menu, kým aplikáciu zatvoríš.`, true);
    return false;
  }
}

function nextLocalDayIso(date = new Date()) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).toISOString();
}

function refreshReviewStatuses() {
  const currentTime = Date.now();
  let changed = false;
  for (const rehearsal of appData.rehearsals) {
    if (rehearsal.status === 'completed' && rehearsal.reviewDueAt) {
      if (new Date(rehearsal.reviewDueAt).getTime() <= currentTime) {
        rehearsal.status = 'reviewDue';
        changed = true;
      }
    }
  }
  if (changed) persist();
}

function ensureParsed(rehearsal) {
  if (rehearsal.type === 'scene') {
    if (rehearsal.parserVersion !== SCENE_PARSER_VERSION || !rehearsal.parsed) {
      rehearsal.parsed = parseScene(rehearsal.text);
      rehearsal.parserVersion = SCENE_PARSER_VERSION;
      rehearsal.session = null;
      if (rehearsal.status === 'inProgress') rehearsal.status = 'draft';
    }
    return rehearsal.parsed;
  }
  if (rehearsal.parserVersion !== PARSER_VERSION || !rehearsal.parsed) {
    rehearsal.parsed = parseText(rehearsal.text);
    rehearsal.parserVersion = PARSER_VERSION;
    rehearsal.session = null;
    if (rehearsal.status === 'inProgress') rehearsal.status = 'draft';
  }
  return rehearsal.parsed;
}

function formatDuration(seconds) {
  const rounded = Math.max(0, Math.round(Number(seconds) || 0));
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  if (hours) return `${hours} h ${minutes} min`;
  return `${minutes} min`;
}

function formatDate(iso) {
  if (!iso) return 'Zatiaľ neotvorená';
  return new Intl.DateTimeFormat('sk-SK', { day: 'numeric', month: 'short' }).format(new Date(iso));
}

function formatRehearsalCount(count) {
  if (count === 1) return '1 repliku';
  if (count >= 2 && count <= 4) return `${count} repliky`;
  return `${count} replík`;
}

function activitySecondsFor(rehearsalId) {
  return Object.values(appData.activity.days).reduce(
    (sum, day) => sum + (Number(day.byRehearsal?.[rehearsalId]) || 0),
    0
  );
}

function coverageFor(rehearsal) {
  if (rehearsal.type === 'scene') {
    const total = rehearsal.parsed?.entries?.filter(entry => entry.type === 'speech' && entry.speaker === rehearsal.character).length ?? 0;
    if (!total) return 0;
    if (['completed', 'reviewDue', 'reviewVerified'].includes(rehearsal.status)) return 100;
    return Math.round(((rehearsal.session?.state?.learnedIndices?.length ?? 0) / total) * 100);
  }
  const sentenceCount = rehearsal.parsed?.sentences?.length ?? 0;
  if (!sentenceCount) return 0;
  if (['completed', 'reviewDue', 'reviewVerified'].includes(rehearsal.status)) return 100;
  const knownEnd = rehearsal.session?.state?.knownEnd ?? -1;
  return Math.max(0, Math.min(100, Math.round(((knownEnd + 1) / sentenceCount) * 100)));
}

function statusInfo(rehearsal) {
  const statuses = {
    draft: ['Nová', 'status-neutral'],
    inProgress: ['Rozpracovaná', 'status-dark'],
    completed: ['Dokončená', 'status-complete'],
    reviewDue: ['Na zopakovanie', 'status-due'],
    reviewVerified: ['Overená', 'status-verified']
  };
  return statuses[rehearsal.status] ?? statuses.draft;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function normalizedDialogueLabel(text = '') { return String(text).toLocaleLowerCase('sk').replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); }

function showView(name) {
  const changedView = currentView !== name;
  currentView = name;
  for (const [viewName, view] of Object.entries(views)) {
    view.classList.toggle('hidden', viewName !== name);
  }
  const inTraining = name === 'training';
  document.title = `${views[name].querySelector('h1')?.textContent || 'Učenie'} – Replika`;
  tracker.setRehearsalId(inTraining ? currentRehearsalId : null);
  const textArea = name === 'memorizer' || name === 'training' || (name === 'library' && !scriptImportState?.returnToGames);
  byId('gamesTabBtn').classList.toggle('active', !textArea);
  byId('gamesTabBtn').setAttribute('aria-current', !textArea ? 'page' : 'false');
  byId('memorizerTabBtn').classList.toggle('active', textArea);
  byId('memorizerTabBtn').setAttribute('aria-current', textArea ? 'page' : 'false');
  byId('mainContent').focus({ preventScroll: true });
  if (changedView) globalThis.scrollTo({ top: 0, behavior: 'auto' });
}

function memorizerText() {
  if (memorizerSource?.kind === 'game') {
    const speech = findGame(memorizerSource.gameId)?.script.speeches.find(item => item.id === memorizerSource.speechId);
    return speech?.practiceText ?? speech?.text ?? '';
  }
  if (memorizerSource?.kind === 'rehearsal') {
    const rehearsal = findRehearsal(memorizerSource.rehearsalId);
    return rehearsal?.practiceText ?? rehearsal?.text ?? '';
  }
  return appData.memorizerDraft ?? '';
}

function resetMemorizerReveal() {
  memorizerRevealed.clear();
  memorizerRevealedSentences.clear();
  memorizerHidden.clear();
  memorizerRevealedLines.clear();
  memorizerAllRevealed = false;
  hoveredMemorizerSentence = null;
  focusedMemorizerSentence = null;
}

function updateMemorizerSentencePreview() {
  const box = byId('memorizerLines');
  const sentenceMode = memorizerMode === 'sentences';
  for (const word of box.querySelectorAll('.memorizer-word')) {
    word.classList.toggle('sentence-preview', sentenceMode && (
      word.dataset.sentenceId === hoveredMemorizerSentence || word.dataset.sentenceId === focusedMemorizerSentence
    ));
  }
}

function renderMemorizer() {
  const game = memorizerSource?.kind === 'game' ? findGame(memorizerSource.gameId) : null;
  const speech = game?.script.speeches.find(item => item.id === memorizerSource.speechId);
  const rehearsal = memorizerSource?.kind === 'rehearsal' ? findRehearsal(memorizerSource.rehearsalId) : null;
  byId('memorizerContext').textContent = speech
    ? `${game.title} · ${speech.speaker} · ${scriptSectionTitle(game, speech.sectionId)}`
    : rehearsal ? rehearsal.title
    : 'Vlož text a precvičuj ho po písmenách, slovách alebo vetách.';
  byId('memorizerBackBtn').classList.toggle('hidden', !speech && !rehearsal);
  byId('memorizerBackBtn').textContent = speech ? '← Späť do scenára' : '← Späť k textom';
  byId('memorizerLibraryBtn').classList.toggle('hidden', Boolean(speech || rehearsal));
  byId('memorizerEditBtn').classList.toggle('hidden', memorizerEditing);
  byId('memorizerEditNote').textContent = speech || rehearsal
    ? 'Upravený text platí iba pre toto cvičenie. Pôvodný text zostane zachovaný.'
    : 'Text sa uloží do tohto prehliadača a do zálohy aplikácie.';
  byId('memorizerEditor').classList.toggle('hidden', !memorizerEditing);
  byId('memorizerPractice').classList.toggle('hidden', memorizerEditing);
  byId('memorizerCancelEditBtn').classList.toggle('hidden', !memorizerText().trim());
  for (const [id, mode] of [['memorizerLettersBtn', 'letters'], ['memorizerWordsBtn', 'words'], ['memorizerSentencesBtn', 'sentences']]) {
    byId(id).classList.toggle('active', memorizerMode === mode);
    byId(id).setAttribute('aria-pressed', String(memorizerMode === mode));
  }
  const sentenceMode = memorizerMode === 'sentences';
  byId('memorizerInstruction').textContent = sentenceMode
    ? 'Povedz repliku spamäti. Ťuknutím odkryješ alebo zakryješ celú vetu.'
    : 'Povedz repliku spamäti. Ťuknutím odkryješ alebo zakryješ slovo.';
  const showSelect = byId('memorizerShowSelect');
  byId('memorizerShowLabel').classList.toggle('hidden', sentenceMode);
  if (!sentenceMode && showSelect.dataset.mode !== memorizerMode) {
    showSelect.replaceChildren(...(memorizerMode === 'letters'
      ? [new Option('1 písmeno', '1'), new Option('2 písmená', '2'), new Option('3 písmená', '3')]
      : [new Option('25 % slov', '25'), new Option('50 % slov', '50'), new Option('75 % slov', '75')]));
    showSelect.dataset.mode = memorizerMode;
  }
  if (!sentenceMode) {
    showSelect.value = String(memorizerMode === 'letters' ? memorizerLetterCount : memorizerWordPercent);
    showSelect.setAttribute('aria-label', memorizerMode === 'letters' ? 'Počet viditeľných písmen' : 'Podiel viditeľných slov');
  }
  const hasReveal = memorizerAllRevealed || memorizerRevealed.size > 0 || memorizerRevealedSentences.size > 0 || memorizerRevealedLines.size > 0;
  byId('memorizerRevealAllBtn').classList.toggle('hidden', sentenceMode && !hasReveal);
  byId('memorizerRevealAllBtn').textContent = sentenceMode ? 'Zakryť všetky vety' : hasReveal ? 'Skryť všetko' : 'Odkryť všetko';

  const box = byId('memorizerLines');
  box.replaceChildren();
  box.classList.toggle('sentence-mode', sentenceMode);
  const lines = splitMemorizerLines(memorizerText());
  const sentenceIds = memorizerSentenceIds(lines);
  let globalWordIndex = 0;
  for (const [lineIndex, line] of lines.entries()) {
    const row = element('div', 'memorizer-line');
    const words = element('div', 'memorizer-line-words');
    let lineWordIndex = 0;
    for (const token of splitMemorizerTokens(line)) {
      if (!isWordToken(token)) { words.append(document.createTextNode(token)); continue; }
      const wordIndex = globalWordIndex++;
      const sentenceId = sentenceIds[wordIndex];
      const sentenceRevealed = memorizerRevealedSentences.has(sentenceId);
      const revealed = sentenceMode ? sentenceRevealed
        : memorizerAllRevealed || memorizerRevealedLines.has(lineIndex) || memorizerRevealed.has(wordIndex)
          || (memorizerMode === 'words' && visibleWordHint(lineWordIndex, memorizerWordPercent) && !memorizerHidden.has(wordIndex));
      const word = element('button', `memorizer-word${revealed ? ' revealed' : ''}`);
      word.type = 'button';
      word.dataset.sentenceId = String(sentenceId);
      word.setAttribute('aria-label', sentenceMode
        ? `${sentenceRevealed ? 'Zakryť' : 'Odkryť'} vetu ${sentenceId + 1}`
        : `${revealed ? 'Skryť' : 'Odkryť'} slovo ${lineWordIndex + 1} v riadku ${lineIndex + 1}`);
      word.setAttribute('aria-pressed', String(revealed));
      if (revealed) word.setAttribute('aria-label', `${word.getAttribute('aria-label')}: ${token}`);
      if (revealed) {
        word.textContent = token;
      } else if (memorizerMode === 'letters') {
        const prefix = visiblePrefix(token, memorizerLetterCount);
        word.append(document.createTextNode(prefix));
        const rest = element('span', 'memorizer-blur', Array.from(token).slice(memorizerLetterCount).join(''));
        rest.setAttribute('aria-hidden', 'true');
        word.append(rest);
      } else {
        const blur = element('span', 'memorizer-blur', token);
        blur.setAttribute('aria-hidden', 'true');
        word.append(blur);
      }
      word.addEventListener('click', () => {
        if (sentenceMode) {
          if (sentenceRevealed) memorizerRevealedSentences.delete(sentenceId);
          else memorizerRevealedSentences.add(sentenceId);
        } else if (memorizerMode === 'words') {
          if (revealed) { memorizerRevealed.delete(wordIndex); memorizerHidden.add(wordIndex); }
          else { memorizerHidden.delete(wordIndex); memorizerRevealed.add(wordIndex); }
        } else if (memorizerRevealed.has(wordIndex)) memorizerRevealed.delete(wordIndex);
        else memorizerRevealed.add(wordIndex);
        if (!sentenceMode) memorizerAllRevealed = false;
        renderMemorizer();
        box.querySelectorAll('.memorizer-word')[wordIndex]?.focus({ preventScroll: true });
      });
      words.append(word);
      lineWordIndex++;
    }
    row.append(words);
    if (!sentenceMode) {
      const lineButton = element('button', 'memorizer-line-toggle text-button', memorizerRevealedLines.has(lineIndex) || memorizerAllRevealed ? 'Skryť riadok' : 'Odkryť riadok');
      lineButton.type = 'button';
      lineButton.addEventListener('click', () => {
        if (memorizerRevealedLines.has(lineIndex)) memorizerRevealedLines.delete(lineIndex);
        else memorizerRevealedLines.add(lineIndex);
        memorizerAllRevealed = false;
        renderMemorizer();
        box.querySelectorAll('.memorizer-line-toggle')[lineIndex]?.focus({ preventScroll: true });
      });
      row.append(lineButton);
    }
    box.append(row);
  }
  updateMemorizerSentencePreview();
}

function openMemorizer(source = null) {
  memorizerSource = source;
  resetMemorizerReveal();
  memorizerEditing = !memorizerText().trim();
  byId('memorizerText').value = memorizerText();
  byId('memorizerMessage').textContent = '';
  showView('memorizer');
  renderMemorizer();
  globalThis.scrollTo({ top: 0, behavior: 'auto' });
}

function syncLibraryTabs() {
  const scene = activeLibraryTab === 'scene';
  byId('rehearsalsTabBtn').classList.toggle('active', !scene);
  byId('rehearsalsTabBtn').setAttribute('aria-selected', String(!scene));
  byId('scenesTabBtn').classList.toggle('active', scene);
  byId('scenesTabBtn').setAttribute('aria-selected', String(scene));
  byId('rehearsalsTabBtn').tabIndex = scene ? -1 : 0;
  byId('scenesTabBtn').tabIndex = scene ? 0 : -1;
  byId('rehearsalsTabBtn').setAttribute('aria-controls', 'rehearsalList');
  byId('scenesTabBtn').setAttribute('aria-controls', 'rehearsalList');
  byId('rehearsalList').setAttribute('aria-labelledby', scene ? 'scenesTabBtn' : 'rehearsalsTabBtn');
}

function formatPlanDate(key) {
  return new Intl.DateTimeFormat('sk-SK', { weekday: 'short', day: 'numeric', month: 'long' }).format(new Date(`${key}T12:00:00`));
}

function replikaCount(count) {
  return `${count} ${count === 1 ? 'replika' : count >= 2 && count <= 4 ? 'repliky' : 'replík'}`;
}

function odsekCount(count) {
  return `${count} ${count === 1 ? 'odsek' : count >= 2 && count <= 4 ? 'odseky' : 'odsekov'}`;
}

function setGamesMessage(message = '', isError = false) {
  const node = byId('gamesMessage'); node.textContent = message; node.classList.toggle('error', isError);
}

function renderGames() {
  const list = byId('gamesList'); list.replaceChildren();
  const games = [...appData.games].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  byId('emptyGames').classList.toggle('hidden', games.length > 0);
  for (const game of games) {
    const card = element('article', 'rehearsal-card');
    const progress = scriptProgress(game);
    const { learned: done, total, percent } = progress;
    const top = element('div', 'card-topline'); const group = element('div', 'card-title-group');
    const meta = `${game.character} · celý scenár · termín ${formatPlanDate(game.deadline)}`;
    group.append(element('h2', '', game.title), element('p', 'card-meta', meta));
    const tools = element('div', 'game-card-tools');
    const menu = element('details', 'card-menu game-card-menu');
    const summary = element('summary', '', '•••'); summary.setAttribute('aria-label', `Možnosti hry ${game.title}`);
    const menuContent = element('div', 'card-menu-panel');
    const exportButton = element('button', '', 'Exportovať zálohu'); exportButton.type = 'button';
    exportButton.addEventListener('click', () => { menu.removeAttribute('open'); downloadBackup(); setGamesMessage('Záloha všetkých dát bola pripravená na stiahnutie.'); });
    const deleteButton = element('button', 'danger-text', 'Odstrániť hru'); deleteButton.type = 'button';
    deleteButton.addEventListener('click', () => { menu.removeAttribute('open'); deleteGame(game.id); });
    menuContent.append(exportButton, deleteButton); menu.append(summary, menuContent);
    tools.append(menu);
    top.append(group, tools);
    const track = element('div', 'mini-progress'); const bar = element('span'); bar.style.width = `${percent}%`; track.append(bar);
    const open = element('button', 'primary', 'Otvoriť hru'); open.type = 'button'; open.addEventListener('click', () => openGame(game.id));
    card.append(top, element('div', 'card-info', `Viem ${done} z ${total} ${total === 1 ? 'repliky' : 'replík'} · ${percent} %`), track, open); list.append(card);
  }
}

function showGames() { currentGameId = null; currentRehearsalId = null; showView('games'); renderGames(); }

async function deleteGame(id) {
  const game = findGame(id); if (!game) return;
  const confirmed = await askConfirm(
    `Odstrániť hru „${game.title}“? Vymaže sa celý scenár a progres. Samostatné texty a celkový historický čas zostanú. Hru nebude možné obnoviť bez exportovanej zálohy.`,
    'Odstrániť hru'
  );
  if (!confirmed) return;
  appData = removeGameData(appData, id);
  if (!persist()) return;
  setGamesMessage(`Hra „${game.title}“ bola odstránená.`);
  renderGames();
}

function scriptSectionTitle(game, id) {
  return game.script.sections.find(section => section.id === id)?.title ?? 'Začiatok';
}

function toggleScriptSpeechHidden(gameId, speechId, hidden) {
  const game = findGame(gameId);
  const speech = game?.script.speeches.find(item => item.id === speechId);
  if (!speech) return;
  const previous = { hidden: speech.hidden, dailyTargets: JSON.parse(JSON.stringify(game.dailyTargets)), updatedAt: game.updatedAt };
  if (!setScriptSpeechHiddenById(appData.games, gameId, speechId, hidden, localDateKey()) || !persist()) {
    speech.hidden = previous.hidden;
    game.dailyTargets = previous.dailyTargets;
    game.updatedAt = previous.updatedAt;
    byId('scriptGameMessage').textContent = 'Zmenu sa nepodarilo uložiť. Skús to znova.';
    byId('scriptGameMessage').classList.add('error');
    return;
  }
  byId('scriptGameMessage').textContent = '';
  byId('scriptGameMessage').classList.remove('error');
  renderScriptGame(true);
  requestAnimationFrame(() => byId(`script-speech-${speechId}`)?.querySelector(hidden ? '.script-restore-speech' : '.script-speech-menu summary')?.focus({ preventScroll: true }));
}

function renderScriptSpeech(game, speech, targetIds, entryById, sectionTitle) {
  const own = speech.speaker === game.character;
  if (speech.hidden) {
    const row = element('article', `script-speech script-speech-collapsed ${own ? 'own-script-speech' : 'partner-script-speech'}`);
    row.id = `script-speech-${speech.id}`;
    const restore = element('button', 'script-restore-speech');
    restore.type = 'button';
    restore.setAttribute('aria-label', `Obnoviť repliku ${speech.order + 1} postavy ${speech.speaker} v scenári`);
    restore.append(element('span', 'script-hidden-label', `${speech.speaker} · skrytá replika`), element('span', 'script-restore-action', 'Obnoviť'));
    restore.addEventListener('click', () => toggleScriptSpeechHidden(game.id, speech.id, false));
    row.append(restore);
    return row;
  }
  const learned = Boolean(speech.learnedAt);
  const revealed = allScriptLinesRevealed || revealedScriptSpeechIds.has(speech.id);
  const row = element('article', `script-speech${own ? ' own-script-speech' : ' partner-script-speech'}${learned ? ' learned' : ''}${targetIds.has(speech.id) ? ' today-target' : ''}`);
  row.id = `script-speech-${speech.id}`;
  const header = element('div', 'script-speech-header');
  header.append(element('strong', 'script-speaker', speech.speaker));
  const menu = element('details', 'card-menu script-speech-menu');
  const menuSummary = element('summary', '', 'Viac');
  menuSummary.setAttribute('aria-label', `Možnosti repliky postavy ${speech.speaker}`);
  const menuContent = element('div', 'card-menu-panel script-speech-menu-panel');
  const visibility = element('button', '', 'Schovať repliku');
  visibility.type = 'button';
  visibility.setAttribute('aria-label', `Schovať repliku ${speech.order + 1} postavy ${speech.speaker} zo scenára`);
  visibility.addEventListener('click', () => toggleScriptSpeechHidden(game.id, speech.id, true));
  menuContent.append(visibility);
  menu.append(menuSummary, menuContent);
  header.append(menu);
  row.append(header);
  const textWrap = element('div', `script-speech-text${own && !revealed ? ' masked' : ''}`);
  const copy = element('div', 'script-speech-copy');
  copy.setAttribute('aria-hidden', String(own && !revealed));
  for (const entryId of speech.entryIds) copy.append(element('p', '', entryById.get(entryId)?.text ?? ''));
  textWrap.append(copy);
  if (own && !revealed) {
    const reveal = element('button', 'script-mask', 'Odkryť repliku'); reveal.type = 'button';
    reveal.setAttribute('aria-label', `Odkryť repliku postavy ${game.character}`);
    reveal.addEventListener('click', () => {
      revealedScriptSpeechIds.add(speech.id); renderScriptGame(true);
      byId(`script-speech-${speech.id}`)?.querySelector('.script-hide-line')?.focus({ preventScroll: true });
    });
    textWrap.append(reveal);
  }
  row.append(textWrap);
  if (own) {
    const note = element('div', 'script-speech-note');
    note.setAttribute('aria-live', 'polite');
    const currentNote = () => findGame(game.id)?.script.speeches.find(item => item.id === speech.id)?.note ?? '';
    const renderNotePrompt = () => note.replaceChildren();
    const renderNoteView = () => {
      note.replaceChildren();
      note.append(element('p', 'script-note-copy', currentNote()));
    };
    const renderNoteEditor = () => {
      note.replaceChildren();
      const label = element('label', 'script-note-label', 'Poznámka k akcii');
      const field = document.createElement('textarea');
      field.id = `script-note-${speech.id}`;
      field.className = 'script-note-input';
      field.rows = 2;
      field.maxLength = 2000;
      field.placeholder = 'Akcia, emócia, pohyb…';
      field.value = currentNote();
      label.htmlFor = field.id;
      const status = element('span', 'script-note-status');
      status.setAttribute('role', 'status');
      status.setAttribute('aria-live', 'polite');
      const actions = element('div', 'script-note-actions');
      const save = element('button', 'primary script-note-save', 'Uložiť a zavrieť');
      save.type = 'button';
      const cancel = element('button', 'text-button script-note-cancel', 'Zrušiť');
      cancel.type = 'button';
      const saveNote = () => {
        const previous = currentNote();
        const next = field.value.trim();
        if (next === previous) { if (next) renderNoteView(); else renderNotePrompt(); return; }
        if (!setScriptSpeechNoteById(appData.games, game.id, speech.id, next) || !persist()) {
          setScriptSpeechNoteById(appData.games, game.id, speech.id, previous);
          status.textContent = 'Poznámku sa nepodarilo uložiť. Skús to znova.';
          status.classList.add('error');
          return;
        }
        noteAction.textContent = next ? 'Upraviť poznámku' : 'Pridať poznámku';
        noteAction.setAttribute('aria-label', `${noteAction.textContent} k replike v časti ${sectionTitle}`);
        if (next) renderNoteView(); else renderNotePrompt();
      };
      save.addEventListener('click', saveNote);
      cancel.addEventListener('click', () => { if (currentNote()) renderNoteView(); else renderNotePrompt(); });
      field.addEventListener('keydown', event => {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); saveNote(); }
      });
      actions.append(save, cancel);
      note.append(label, field, actions, status);
    };
    if (speech.note) renderNoteView(); else renderNotePrompt();
    row.append(note);
    const noteAction = element('button', '', speech.note ? 'Upraviť poznámku' : 'Pridať poznámku');
    noteAction.type = 'button';
    noteAction.setAttribute('aria-label', `${noteAction.textContent} k replike v časti ${sectionTitle}`);
    noteAction.addEventListener('click', () => { menu.removeAttribute('open'); renderNoteEditor(); note.querySelector('textarea')?.focus(); });
    menuContent.prepend(noteAction);
    const controls = element('div', 'script-speech-controls');
    const memorize = element('button', 'secondary script-memorize', 'Učiť túto repliku');
    memorize.type = 'button';
    memorize.setAttribute('aria-label', `Učiť túto repliku postavy ${game.character} po písmenách alebo slovách`);
    memorize.addEventListener('click', () => openMemorizer({ kind: 'game', gameId: game.id, speechId: speech.id }));
    controls.append(memorize);
    if (revealed) {
      const hide = element('button', 'text-button script-hide-line', 'Zakryť text'); hide.type = 'button';
      hide.addEventListener('click', () => {
        revealedScriptSpeechIds.delete(speech.id); allScriptLinesRevealed = false; renderScriptGame(true);
        byId(`script-speech-${speech.id}`)?.querySelector('.script-mask')?.focus({ preventScroll: true });
      });
      controls.append(hide);
    }
    const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.checked = learned;
    checkbox.className = 'script-known-checkbox'; checkbox.setAttribute('aria-label', `Viem repliku v časti ${sectionTitle}`);
    const knownText = element('span', 'script-known-label', 'Viem');
    checkbox.addEventListener('change', () => {
      const currentSpeech = findGame(game.id)?.script.speeches.find(item => item.id === speech.id);
      const previous = currentSpeech?.learnedAt ?? null;
      if (!setScriptSpeechLearnedById(appData.games, game.id, speech.id, checkbox.checked ? nowIso() : null)) {
        checkbox.checked = Boolean(previous); return;
      }
      if (!persist()) {
        setScriptSpeechLearnedById(appData.games, game.id, speech.id, previous);
        checkbox.checked = Boolean(previous); return;
      }
      row.classList.add(checkbox.checked ? 'is-learning-complete' : 'is-learning-restored');
      knownText.textContent = checkbox.checked ? 'Hotovo' : 'Viem';
      setTimeout(() => { if (currentView === 'scriptGame' && currentGameId === game.id) renderScriptGame(true); }, globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 520);
    });
    const knownLabel = element('label', 'script-known-control');
    knownLabel.append(checkbox, knownText);
    controls.append(knownLabel); row.append(controls);
  }
  return row;
}

function renderScriptGame(keepScroll = false) {
  const game = findGame(currentGameId); if (!game) return showGames();
  const scrollTop = keepScroll ? globalThis.scrollY : 0;
  const today = localDateKey();
  const hadTarget = Boolean(game.dailyTargets?.[today]);
  const target = ensureDailyTarget(game, today, nowIso());
  if (!hadTarget) {
    if (!persist()) return;
    return renderScriptGame(keepScroll);
  }
  const targetIds = new Set(target.speechIds);
  const progress = scriptProgress(game); const pace = scriptDailyPace(game, today);
  byId('scriptGameHeading').textContent = game.title;
  document.title = `${game.title} – Replika`;
  byId('scriptGameMeta').textContent = `${game.character} · termín ${formatPlanDate(game.deadline)}`;
  byId('scriptProgressLabel').textContent = `Viem ${progress.learned} z ${progress.total} ${progress.total === 1 ? 'repliky' : 'replík'} · ${progress.percent} %`;
  byId('scriptPaceLabel').textContent = pace.impossible ? 'Termín už nie je možné stihnúť bez zmeny.' : `${pace.availableDays} dní na učenie`;
  byId('scriptPaceLabel').classList.toggle('error', pace.impossible);
  byId('scriptProgressBar').style.width = `${progress.percent}%`;
  byId('goToTodayTargetBtn').textContent = isDailyTargetComplete(game, today) ? 'Zobraziť cieľ' : 'Prejsť k replike';
  const toggle = byId('toggleAllScriptLinesBtn');
  toggle.textContent = allScriptLinesRevealed ? 'Skryť repliky' : 'Odkryť repliky';
  toggle.setAttribute('aria-pressed', String(allScriptLinesRevealed));

  const todayPanel = byId('scriptTodayPanel'); todayPanel.replaceChildren();
  const todayCopy = element('div');
  const todayHeading = element('h2', '', game.daysOff.includes(today) ? 'Dnes máš voľno' : isDailyTargetComplete(game, today) ? 'Dnes hotovo' : `${replikaCount(target.speechIds.filter(id => !game.script.speeches.find(speech => speech.id === id)?.learnedAt).length)} na dnes`);
  todayHeading.id = 'scriptTodayHeading';
  todayCopy.append(element('p', 'script-today-kicker', 'Dnešný cieľ'), todayHeading);
  const targetMinutes = target.speechIds.reduce((sum, id) => sum + estimateMinutes(game.script.speeches.find(speech => speech.id === id)?.text ?? ''), 0);
  todayCopy.append(element('p', 'muted-copy', target.speechIds.length ? `Približne ${targetMinutes} min · pokračuj v scenári` : game.daysOff.includes(today) ? 'Dnes máš označený voľný deň.' : 'Všetky repliky sú hotové.'));
  todayPanel.append(todayCopy);
  if (isDailyTargetComplete(game, today) && scriptOwnSpeeches(game).some(speech => !speech.learnedAt)) {
    const more = element('button', 'secondary', 'Pokračovať ďalej'); more.type = 'button';
    more.addEventListener('click', () => {
      const currentGame = findGame(game.id); if (!currentGame) return;
      extendDailyTarget(currentGame, today, nowIso()); persist(); renderScriptGame();
      requestAnimationFrame(() => byId('goToTodayTargetBtn').click());
    });
    todayPanel.append(more);
  }

  byId('scriptGameDeadline').value = game.deadline;
  const daysOff = byId('scriptGameDaysOff'); daysOff.replaceChildren();
  for (const date of game.daysOff) {
    const remove = element('button', '', `Voľno ${formatPlanDate(date)} ×`); remove.type = 'button';
    remove.setAttribute('aria-label', `Zrušiť voľný deň ${formatPlanDate(date)}`);
    remove.addEventListener('click', () => { game.daysOff = game.daysOff.filter(day => day !== date); game.updatedAt = nowIso(); persist(); renderScriptGame(true); });
    daysOff.append(remove);
  }

  const sectionIds = new Set(game.script.entries.map(entry => entry.sectionId));
  const sections = game.script.sections.filter(section => sectionIds.has(section.id));
  if (!sections.some(section => section.id === visibleScriptSectionId)) {
    const firstTarget = game.script.speeches.find(speech => speech.id === target.speechIds[0]);
    visibleScriptSectionId = game.focusSectionId && sectionIds.has(game.focusSectionId)
      ? game.focusSectionId
      : firstTarget?.sectionId ?? sections[0]?.id ?? null;
  }
  const select = byId('scriptSectionSelect'); select.replaceChildren();
  for (const [index, section] of sections.entries()) select.append(new Option(`${index + 1}/${sections.length} · ${section.title}`, section.id));
  select.value = visibleScriptSectionId ?? '';
  const documentBox = byId('scriptDocument'); documentBox.replaceChildren();
  const sectionTitle = scriptSectionTitle(game, visibleScriptSectionId);
  documentBox.setAttribute('aria-label', `Scenár · ${sectionTitle}`);
  const entryById = new Map(game.script.entries.map(entry => [entry.id, entry]));
  const speechById = new Map(game.script.speeches.map(speech => [speech.id, speech]));
  const renderedSpeeches = new Set();
  const fragment = document.createDocumentFragment();
  for (const entry of scriptEntriesInSection(game.script, visibleScriptSectionId)) {
    if (entry.speechId) {
      if (renderedSpeeches.has(entry.speechId)) continue;
      renderedSpeeches.add(entry.speechId);
      const speech = speechById.get(entry.speechId);
      if (speech) fragment.append(renderScriptSpeech(game, speech, targetIds, entryById, sectionTitle));
      continue;
    }
    if (entry.type === 'castHeading' || entry.type === 'castName') {
      fragment.append(element('p', entry.type === 'castHeading' ? 'script-cast-heading' : 'script-cast-name', entry.rawText));
    } else if (entry.type === 'heading') {
      const heading = element('section', 'script-section-heading'); heading.id = `script-section-${entry.sectionId}`;
      heading.append(element('h2', '', entry.text));
      if (game.script.sections.some(section => section.id === entry.sectionId && section.headingEntryId === entry.id)) {
        const focus = element('button', game.focusSectionId === entry.sectionId ? 'secondary active-focus' : 'text-button', game.focusSectionId === entry.sectionId ? 'Učím sa túto časť' : 'Učiť teraz'); focus.type = 'button';
        focus.setAttribute('aria-pressed', String(game.focusSectionId === entry.sectionId));
        focus.addEventListener('click', () => { setScriptFocus(game, entry.sectionId, today, nowIso()); persist(); renderScriptGame(true); });
        heading.append(focus);
      }
      fragment.append(heading);
    } else if (entry.type === 'direction') {
      fragment.append(element('p', 'script-direction', entry.rawText));
    } else {
      fragment.append(element('p', `script-prose${entry.ambiguous ? ' ambiguous' : ''}`, entry.rawText));
    }
  }
  documentBox.append(fragment);
  if (keepScroll) requestAnimationFrame(() => globalThis.scrollTo({ top: scrollTop, behavior: 'auto' }));
}

function openGame(id) {
  const game = findGame(id); if (!game) return showGames();
  const changedGame = currentGameId !== id;
  if (changedGame) { revealedScriptSpeechIds.clear(); allScriptLinesRevealed = false; visibleScriptSectionId = null; }
  currentGameId = id;
  showView('scriptGame'); renderScriptGame();
  if (changedGame) requestAnimationFrame(() => globalThis.scrollTo({ top: 0, behavior: 'auto' }));
}

function renderLibrary() {
  byId('backFromLibraryBtn').textContent = '← Učiť repliku';
  refreshReviewStatuses();
  syncLibraryTabs();
  for (const id of selectedRehearsalIds) {
    if (!findRehearsal(id)) selectedRehearsalIds.delete(id);
  }
  const list = byId('rehearsalList');
  list.replaceChildren();
  const sorted = appData.rehearsals.filter(item => item.type === activeLibraryTab && !item.gameId).sort((a, b) => {
    const aTime = a.lastOpenedAt ?? a.createdAt;
    const bTime = b.lastOpenedAt ?? b.createdAt;
    return String(bTime).localeCompare(String(aTime));
  });

  byId('libraryHeading').textContent = activeLibraryTab === 'scene' ? 'Scény' : 'Repliky';
  document.title = `${byId('libraryHeading').textContent} – Replika`;
  const isScene = activeLibraryTab === 'scene';
  byId('newRehearsalBtn').textContent = isScene ? 'Pridať scénu' : 'Pridať repliku';
  byId('newRehearsalBtn').classList.toggle('hidden', sorted.length === 0);
  byId('selectLibraryBtn').classList.toggle('hidden', sorted.length === 0 && !selectionMode);
  byId('emptyLibraryHeading').textContent = isScene ? 'Začni prvou scénou' : 'Začni prvou replikou';
  byId('emptyLibraryDescription').textContent = isScene
    ? 'Vlož dialóg a vyber svoju postavu. Text zostane v tomto prehliadači.'
    : 'Vlož text a precvičuj ho vo vlastnom tempe. Zostane v tomto prehliadači.';
  byId('emptyAddBtn').textContent = isScene ? 'Pridať scénu' : 'Pridať repliku';
  byId('sceneImportBtn').classList.toggle('hidden', activeLibraryTab !== 'scene');
  const visibleIds = sorted.map(item => item.id);
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every(id => selectedRehearsalIds.has(id));
  byId('selectLibraryBtn').textContent = selectionMode ? 'Zrušiť výber' : 'Označiť';
  byId('selectionActions').classList.toggle('hidden', !selectionMode);
  byId('selectionCount').textContent = `${selectedRehearsalIds.size} označených`;
  byId('selectAllLibraryBtn').textContent = allVisibleSelected ? 'Zrušiť označenie v karte' : 'Označiť všetko v karte';
  byId('deleteSelectedBtn').disabled = selectedRehearsalIds.size === 0;
  byId('emptyLibrary').classList.toggle('hidden', sorted.length > 0 || !byId('editorPanel').classList.contains('hidden') || !byId('sceneEditorPanel').classList.contains('hidden'));
  for (const rehearsal of sorted) list.append(createRehearsalCard(rehearsal));

  updateTodayTime();
}

function createRehearsalCard(rehearsal) {
  const card = element('article', 'rehearsal-card');
  const selected = selectedRehearsalIds.has(rehearsal.id);
  card.classList.toggle('selected', selectionMode && selected);
  const top = element('div', 'card-topline');
  const titleGroup = element('div', 'card-title-group');
  const title = element('h2', '', rehearsal.title);
  const metadata = rehearsal.type === 'scene'
    ? [rehearsal.character, replikaCount(rehearsal.parsed?.entries?.filter(entry => entry.type === 'speech').length ?? 0)].join(' · ')
    : [rehearsal.play, rehearsal.character, rehearsal.scene].filter(Boolean).join(' · ');
  titleGroup.append(title);
  if (metadata) titleGroup.append(element('p', 'card-meta', metadata));

  const [statusLabel, statusClass] = statusInfo(rehearsal);
  top.append(titleGroup, element('span', `status-chip ${statusClass}`, statusLabel));

  if (selectionMode) {
    const selector = element('label', 'card-selector');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox'; checkbox.checked = selected;
    checkbox.setAttribute('aria-label', `Označiť ${rehearsal.title}`);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selectedRehearsalIds.add(rehearsal.id);
      else selectedRehearsalIds.delete(rehearsal.id);
      renderLibrary();
    });
    selector.append(checkbox); top.prepend(selector);
  }

  const coverage = coverageFor(rehearsal);
  const info = element('div', 'card-info');
  info.append(
    element('span', '', `${coverage} % pokrytie`),
    element('span', '', `${formatDuration(activitySecondsFor(rehearsal.id))} · ${formatDate(rehearsal.lastOpenedAt)}`)
  );
  const track = element('div', 'mini-progress');
  const bar = element('span');
  bar.style.width = `${coverage}%`;
  track.append(bar);

  if (selectionMode) {
    card.append(top, info, track);
    return card;
  }

  const actions = element('div', 'card-actions');
  const primary = element('button', 'primary');
  primary.type = 'button';
  primary.textContent = rehearsal.type === 'rehearsal' ? 'Učiť po písmenách' : rehearsal.status === 'inProgress'
    ? 'Pokračovať'
    : rehearsal.status === 'reviewDue'
      ? 'Spustiť kontrolu'
      : rehearsal.status === 'draft'
        ? 'Začať učiť'
        : 'Precvičiť znova';
  primary.addEventListener('click', () => rehearsal.type === 'rehearsal' ? openMemorizer({ kind: 'rehearsal', rehearsalId: rehearsal.id }) : openRehearsal(rehearsal.id));
  actions.append(primary);

  if (rehearsal.status === 'inProgress') {
    const restart = element('button', 'secondary', rehearsal.type === 'rehearsal' ? 'Krokový tréning' : 'Začať odznova');
    restart.type = 'button';
    restart.addEventListener('click', () => rehearsal.type === 'rehearsal' ? openRehearsal(rehearsal.id) : confirmRestart(rehearsal.id));
    actions.append(restart);
  }

  const menu = element('details', 'card-menu');
  const summary = element('summary', '', 'Možnosti');
  const menuContent = element('div', 'card-menu-panel');
  const editButton = element('button', '', 'Upraviť');
  editButton.type = 'button';
  editButton.addEventListener('click', () => rehearsal.type === 'scene' ? openSceneEditor(rehearsal.id) : openEditor(rehearsal.id));
  const deleteButton = element('button', 'danger-text', 'Odstrániť');
  deleteButton.type = 'button';
  deleteButton.addEventListener('click', () => deleteRehearsal(rehearsal.id));
  menuContent.append(editButton, deleteButton);
  menu.append(summary, menuContent);
  actions.append(menu);

  card.append(top, info, track, actions);
  return card;
}

function openEditor(id = null) {
  setLibraryMessage();
  editingRehearsalId = id;
  editingType = 'rehearsal';
  const rehearsal = id ? findRehearsal(id) : null;
  byId('editorHeading').textContent = rehearsal ? 'Upraviť repliku' : 'Nová replika';
  byId('rehearsalTitle').value = rehearsal?.title ?? '';
  byId('rehearsalText').value = rehearsal?.text ?? '';
  byId('rehearsalPlay').value = rehearsal?.play ?? '';
  byId('rehearsalCharacter').value = rehearsal?.character ?? '';
  byId('rehearsalScene').value = rehearsal?.scene ?? '';
  byId('editorPanel').classList.remove('hidden');
  byId('emptyLibrary').classList.add('hidden');
  byId('rehearsalTitle').focus();
}

function closeEditor() {
  editingRehearsalId = null;
  editingType = 'rehearsal';
  byId('rehearsalForm').reset();
  byId('editorPanel').classList.add('hidden');
  renderLibrary();
}

function updateScenePreview() {
  const preview = byId('scenePreview');
  const select = byId('sceneCharacter');
  const parsed = parseScene(byId('sceneText').value);
  preview.replaceChildren();
  select.replaceChildren();
  if (parsed.errors.length) {
    preview.textContent = parsed.errors[0];
    preview.classList.remove('hidden');
    select.append(new Option('Najprv oprav scenár', ''));
    select.disabled = true;
    return parsed;
  }
  preview.textContent = `Rozpoznané postavy: ${parsed.speakers.join(', ')} · ${replikaCount(parsed.entries.filter(entry => entry.type === 'speech').length)}`;
  preview.classList.remove('hidden');
  select.append(new Option('Vyber postavu', ''));
  for (const speaker of parsed.speakers) select.append(new Option(speaker, speaker));
  select.disabled = false;
  return parsed;
}

function openSceneEditor(id = null) {
  setLibraryMessage();
  editingRehearsalId = id;
  editingType = 'scene';
  const rehearsal = id ? findRehearsal(id) : null;
  byId('sceneEditorHeading').textContent = rehearsal ? 'Upraviť scénu' : 'Nová scéna';
  byId('sceneTitle').value = rehearsal?.title ?? '';
  byId('sceneText').value = rehearsal?.text ?? '';
  byId('sceneEditorPanel').classList.remove('hidden');
  byId('editorPanel').classList.add('hidden');
  updateScenePreview();
  if (rehearsal?.character) byId('sceneCharacter').value = rehearsal.character;
  byId('emptyLibrary').classList.add('hidden');
  byId('sceneTitle').focus();
}

function closeSceneEditor() {
  editingRehearsalId = null;
  editingType = 'rehearsal';
  byId('sceneForm').reset();
  byId('scenePreview').classList.add('hidden');
  byId('sceneEditorPanel').classList.add('hidden');
  renderLibrary();
}

function importSourceTitle(name = '') {
  return String(name).replace(/\.[^.]+$/u, '').trim() || 'Importovaný scenár';
}

function closeScriptImport() {
  const returnToGames = scriptImportState?.returnToGames;
  scriptImportState = null;
  byId('scriptImportForm').reset();
  byId('scriptImportPreview').replaceChildren();
  byId('scriptImportCharacter').replaceChildren();
  byId('scriptImportIssues').replaceChildren();
  byId('importDaysOff').replaceChildren();
  byId('gameImportOptions').classList.add('hidden');
  byId('scriptImportCharacterStep').classList.add('hidden');
  byId('scriptImportConfirmStep').classList.add('hidden');
  document.querySelector('.script-import-days-off').removeAttribute('open');
  byId('confirmScriptImportBtn').classList.add('primary');
  byId('confirmScriptImportBtn').textContent = 'Vytvoriť hru';
  byId('confirmScriptImportBtn').disabled = true;
  byId('scriptImportPanel').classList.add('hidden');
  byId('scriptImportFileButton').textContent = 'Vybrať DOCX';
  document.querySelector('.library-tabs').classList.remove('hidden');
  document.querySelector('.library-header-actions').classList.remove('hidden');
  if (returnToGames) showGames(); else renderLibrary();
}

function openScriptImport() {
  setLibraryMessage();
  const returnToGames = currentView === 'games';
  scriptImportState = { returnToGames };
  showView('library');
  byId('libraryHeading').textContent = 'Importovať scenár';
  document.title = 'Importovať scenár – Replika';
  byId('backFromLibraryBtn').textContent = returnToGames ? '← Hry' : '← Scény';
  document.querySelector('.library-tabs').classList.toggle('hidden', returnToGames);
  document.querySelector('.library-header-actions').classList.toggle('hidden', returnToGames);
  editingRehearsalId = null;
  byId('editorPanel').classList.add('hidden');
  byId('sceneEditorPanel').classList.add('hidden');
  byId('scriptImportPanel').classList.remove('hidden');
  byId('emptyLibrary').classList.add('hidden');
  byId('scriptImportFileButton').focus();
}

function collectUnknownResolutions() {
  return Object.fromEntries([...document.querySelectorAll('[data-import-type]')]
    .filter(select => select.value !== select.dataset.importDefault)
    .map(select => {
      const speaker = select.closest('.import-choice')?.querySelector('[data-import-speaker]')?.value;
      return [select.dataset.importType, select.value === 'speech' ? `speech:${speaker}` : select.value];
    }));
}

function renderScriptImportPreviewContent() {
  const preview = byId('scriptImportPreview');
  const character = byId('scriptImportCharacter').value;
  const issues = byId('scriptImportIssues');
  preview.replaceChildren(); issues.replaceChildren();
  if (!scriptImportState) return;
  const { sourceTitle, fingerprint } = scriptImportState;
  scriptImportState.resolutions = { ...scriptImportState.resolutions, ...collectUnknownResolutions() };
  const parsedDocument = parseScriptDocument(scriptImportState.paragraphs, scriptImportState.resolutions);
  scriptImportState.document = parsedDocument;
  if (!character) {
    preview.textContent = `Rozpoznané postavy: ${parsedDocument.speakers.join(', ')}. Vyber svoju postavu.`;
    return;
  }
  scriptImportState.draft = { script: parsedDocument, character };
  const ownLines = parsedDocument.speeches.filter(speech => speech.speaker === character).length;
  const duplicate = appData.games.some(game => game.importFingerprint === fingerprint && game.character === character);
  preview.append(element('strong', '', `${odsekCount(parsedDocument.entries.length)} · ${replikaCount(parsedDocument.speeches.length)} · ${replikaCount(ownLines)} tvojej postavy`));
  preview.append(element('p', 'muted-copy', duplicate ? 'Tento scenár s rovnakou postavou už v knižnici je. Import vytvorí samostatnú novú hru.' : `Zdroj: ${sourceTitle}. Každý odsek zostane na pôvodnom mieste.`));
  byId('gameImportOptions').classList.remove('hidden');
  if (!byId('scriptImportGameTitle').value) byId('scriptImportGameTitle').value = sourceTitle;
  if (!byId('scriptImportDeadline').value) { const deadline = new Date(); deadline.setDate(deadline.getDate() + 30); byId('scriptImportDeadline').value = localDateKey(deadline); }
  renderImportDaysOff();

  const ambiguousEntries = parsedDocument.entries.filter(entry => entry.ambiguous);
  if (ambiguousEntries.length) {
    issues.append(element('h3', '', `Nejasné bloky · ${ambiguousEntries.length}`));
    issues.append(element('p', 'field-help', 'Nemusíš ich opravovať. V scenári zostanú viditeľné ako text alebo pokračovanie repliky. Ak vieš, čo znamenajú, môžeš typ spresniť.'));
    for (const unknown of ambiguousEntries) {
      const row = element('div', 'import-choice');
      row.append(element('p', '', unknown.rawText));
      const select = element('select');
      select.dataset.importType = unknown.id;
      select.dataset.importDefault = unknown.type;
      select.setAttribute('aria-label', `Typ bloku: ${unknown.rawText}`);
      select.append(new Option(unknown.type === 'continuation' ? `Pokračovanie repliky ${unknown.speaker}` : 'Ponechať ako obyčajný text', unknown.type));
      select.append(new Option('Nadpis', 'heading'), new Option('Scénická poznámka', 'direction'), new Option('Replika postavy…', 'speech'));
      select.value = scriptImportState.resolutions[unknown.id] ?? unknown.type;
      select.addEventListener('change', () => renderScriptImportPreview());
      row.append(select);
      if (select.value === 'speech') {
        const speaker = element('select'); speaker.dataset.importSpeaker = unknown.id; speaker.setAttribute('aria-label', `Postava bloku: ${unknown.rawText}`);
        for (const name of parsedDocument.speakers) speaker.append(new Option(name, name));
        speaker.value = character; speaker.addEventListener('change', () => renderScriptImportPreview()); row.append(speaker);
      }
      issues.append(row);
    }
  }
  byId('confirmScriptImportBtn').disabled = ownLines === 0;
}

function renderScriptImportPreview() {
  const preview = byId('scriptImportPreview');
  const confirmButton = byId('confirmScriptImportBtn');
  preview.classList.remove('import-preview-error');
  preview.setAttribute('aria-busy', 'true');
  confirmButton.disabled = true;
  byId('gameImportOptions').classList.add('hidden');
  try {
    renderScriptImportPreviewContent();
  } catch (error) {
    byId('scriptImportIssues').replaceChildren();
    preview.replaceChildren(
      element('strong', '', 'Náhľad sa nepodarilo pripraviť.'),
      element('p', 'muted-copy', 'Obnov stránku a vyber DOCX znova. Ak problém zostane, exportuj zálohu pred ďalším pokusom.')
    );
    preview.classList.add('import-preview-error');
    setLibraryMessage(`Import sa zastavil: ${error.message}`, true);
    console.error('Script import preview failed', error);
  } finally {
    preview.setAttribute('aria-busy', 'false');
  }
}

function renderImportDaysOff() {
  const box = byId('importDaysOff'); box.replaceChildren();
  for (const date of scriptImportState?.daysOff ?? []) { const button = element('button', '', `Voľno ${formatPlanDate(date)} ×`); button.type = 'button'; button.addEventListener('click', () => { scriptImportState.daysOff = scriptImportState.daysOff.filter(day => day !== date); renderImportDaysOff(); }); box.append(button); }
}

function prepareScriptImport(paragraphs, sourceTitle) {
  const parsedDocument = parseScriptDocument(paragraphs);
  if (!parsedDocument.speakers.length) throw new Error('Scenár neobsahuje rozpoznateľné repliky v tvare MENO: text.');
  scriptImportState = {
    paragraphs,
    document: parsedDocument,
    sourceTitle: importSourceTitle(sourceTitle),
    fingerprint: fingerprintScript(paragraphs),
    resolutions: {},
    daysOff: [],
    draft: null,
    returnToGames: scriptImportState?.returnToGames ?? false
  };
  const select = byId('scriptImportCharacter');
  select.replaceChildren(); select.append(new Option('Vyber postavu', ''));
  for (const speaker of parsedDocument.speakers) select.append(new Option(speaker, speaker));
  select.disabled = false;
  byId('scriptImportFileButton').textContent = 'Zmeniť DOCX';
  byId('scriptImportCharacterStep').classList.remove('hidden');
  byId('scriptImportConfirmStep').classList.remove('hidden');
  byId('scriptImportPreview').classList.remove('hidden');
  renderScriptImportPreview();
}

function confirmScriptImport() {
  const state = scriptImportState;
  const character = byId('scriptImportCharacter').value;
  if (!state?.draft || !character) return;
  const title = byId('scriptImportGameTitle').value.trim(); const deadline = byId('scriptImportDeadline').value;
  if (!title || !deadline) { setLibraryMessage('Doplň názov hry a termín učenia.', true); return; }
  const timestamp = nowIso(); const gameId = newId();
  const script = parseScriptDocument(state.paragraphs, state.resolutions);
  const ownCount = script.speeches.filter(speech => speech.speaker === character).length;
  if (!ownCount) { setLibraryMessage(`V scenári sa nenašla žiadna replika postavy ${character}.`, true); return; }
  appData.games.push(normalizeGame({
    id: gameId, title, character, importFingerprint: state.fingerprint,
    startDate: localDateKey(), deadline, daysOff: state.daysOff, focusSectionId: null,
    script, dailyTargets: {}, createdAt: timestamp, updatedAt: timestamp
  }));
  if (!persist(`Hra „${title}“ bola uložená s celým scenárom a ${ownCount} replikami postavy ${character}.`)) return;
  closeScriptImport();
  openGame(gameId);
}

async function saveRehearsalFromForm(event) {
  event.preventDefault();
  const title = byId('rehearsalTitle').value.trim();
  const text = byId('rehearsalText').value.trim();
  if (!title || !text) return;
  const parsed = parseText(text);
  if (!parsed.sentences.length) {
    setLibraryMessage('Text neobsahuje žiadnu použiteľnú vetu.', true);
    return;
  }

  const existing = editingRehearsalId ? findRehearsal(editingRehearsalId) : null;
  if (existing && existing.text !== text && existing.session) {
    const confirmed = await askConfirm(
      'Zmena textu vynuluje rozpracovaný postup tejto repliky. Historický čas zostane zachovaný.',
      'Zmeniť text'
    );
    if (!confirmed) return;
  }

  const timestamp = nowIso();
  if (existing) {
    const textChanged = existing.text !== text;
    Object.assign(existing, {
      title,
      text,
      play: byId('rehearsalPlay').value.trim(),
      character: byId('rehearsalCharacter').value.trim(),
      scene: byId('rehearsalScene').value.trim(),
      updatedAt: timestamp
    });
    if (textChanged) {
      existing.practiceText = undefined;
      existing.parsed = parsed;
      existing.parserVersion = PARSER_VERSION;
      existing.session = null;
      existing.status = 'draft';
      existing.reviewDueAt = null;
      existing.reviewCompletedAt = null;
    }
  } else {
    appData.rehearsals.push(normalizeRehearsal({
      id: newId(),
      title,
      text,
      play: byId('rehearsalPlay').value.trim(),
      character: byId('rehearsalCharacter').value.trim(),
      scene: byId('rehearsalScene').value.trim(),
      parsed,
      parserVersion: PARSER_VERSION,
      createdAt: timestamp,
      updatedAt: timestamp
    }));
  }

  if (persist('Replika bola uložená.')) closeEditor();
}

async function saveSceneFromForm(event) {
  event.preventDefault();
  const title = byId('sceneTitle').value.trim();
  const text = byId('sceneText').value.trim();
  const character = byId('sceneCharacter').value;
  let parsed;
  try { parsed = validateScene(parseScene(text), character); } catch (error) { setLibraryMessage(error.message, true); return; }
  const existing = editingRehearsalId ? findRehearsal(editingRehearsalId) : null;
  const changed = existing && (existing.text !== text || existing.character !== character);
  if (changed && existing.session) {
    const confirmed = await askConfirm('Zmena scenára alebo postavy vynuluje rozpracovaný postup tejto scény. Historický čas zostane zachovaný.', 'Zmeniť scénu');
    if (!confirmed) return;
  }
  const timestamp = nowIso();
  if (existing) {
    Object.assign(existing, { title, text, character, parsed, parserVersion: SCENE_PARSER_VERSION, updatedAt: timestamp });
    if (changed) Object.assign(existing, { session: null, status: 'draft', reviewDueAt: null, reviewCompletedAt: null });
  } else {
    appData.rehearsals.push(normalizeRehearsal({ id: newId(), type: 'scene', title, text, character, parsed, parserVersion: SCENE_PARSER_VERSION, createdAt: timestamp, updatedAt: timestamp }));
  }
  if (persist('Scéna bola uložená.')) closeSceneEditor();
}

async function deleteRehearsal(id) {
  const rehearsal = findRehearsal(id);
  if (!rehearsal) return;
  const confirmed = await askConfirm(
    `Odstrániť repliku „${rehearsal.title}“? Celkový čas zostane v súhrne, ale repliku nebude možné obnoviť bez backupu.`,
    'Odstrániť'
  );
  if (!confirmed) return;
  appData.rehearsals = appData.rehearsals.filter(item => item.id !== id);
  for (const day of Object.values(appData.activity.days)) delete day.byRehearsal?.[id];
  persist('Replika bola odstránená.');
  renderLibrary();
}

function toggleSelectionMode() {
  selectionMode = !selectionMode;
  if (!selectionMode) selectedRehearsalIds.clear();
  renderLibrary();
}

function toggleSelectAllVisible() {
  const visible = appData.rehearsals.filter(item => item.type === activeLibraryTab);
  const allSelected = visible.length > 0 && visible.every(item => selectedRehearsalIds.has(item.id));
  for (const rehearsal of visible) {
    if (allSelected) selectedRehearsalIds.delete(rehearsal.id);
    else selectedRehearsalIds.add(rehearsal.id);
  }
  renderLibrary();
}

async function deleteSelectedRehearsals() {
  const ids = [...selectedRehearsalIds].filter(id => findRehearsal(id));
  if (!ids.length) return;
  const confirmed = await askConfirm(
    `Odstrániť ${ids.length} označených položiek? Ich rozpracované učenie nebude možné obnoviť bez backupu.`,
    'Odstrániť označené'
  );
  if (!confirmed) return;
  const idSet = new Set(ids);
  appData.rehearsals = appData.rehearsals.filter(item => !idSet.has(item.id));
  for (const day of Object.values(appData.activity.days)) {
    for (const id of ids) delete day.byRehearsal?.[id];
  }
  selectedRehearsalIds.clear();
  selectionMode = false;
  persist(`${ids.length} položiek bolo odstránených.`);
  renderLibrary();
}

async function confirmRestart(id) {
  const rehearsal = findRehearsal(id);
  if (!rehearsal) return;
  const confirmed = await askConfirm('Rozpracovaný postup sa vynuluje. Text a štatistiky zostanú zachované.', 'Začať odznova');
  if (confirmed) openRehearsal(id, true);
}

function openRehearsal(id, restart = false) {
  const rehearsal = findRehearsal(id);
  if (!rehearsal) return;
  byId('backToLibraryBtn').textContent = rehearsal.gameId && findGame(rehearsal.gameId) ? '← Hra' : '← Knižnica';
  const parsed = ensureParsed(rehearsal);
  if (rehearsal.type === 'scene') {
    try { validateScene(parsed, rehearsal.character); } catch (error) { setLibraryMessage(error.message, true); return; }
    const resumable = rehearsal.session?.status === 'active';
    if (rehearsal.status === 'reviewDue' && (!resumable || rehearsal.session?.kind !== 'review') && !restart) {
      rehearsal.session = createSceneReviewSession(parsed, rehearsal.character);
    } else if (restart || !resumable) {
      rehearsal.session = createSceneSession(parsed, rehearsal.character);
      rehearsal.status = 'inProgress';
    }
    rehearsal.lastOpenedAt = nowIso(); rehearsal.updatedAt = rehearsal.lastOpenedAt; currentRehearsalId = rehearsal.id;
    persist(); showView('training'); renderTraining(); byId('trainingHeading').focus(); return;
  }
  if (!parsed.sentences.length) {
    setLibraryMessage('Táto replika nemá použiteľný text.', true);
    return;
  }

  const resumable = rehearsal.session?.status === 'active';
  if (rehearsal.status === 'reviewDue' && (!resumable || rehearsal.session?.kind !== 'review') && !restart) {
    rehearsal.session = createReviewSession(parsed);
  } else if (restart || !resumable) {
    rehearsal.session = createSession(parsed);
    rehearsal.status = 'inProgress';
  }

  rehearsal.lastOpenedAt = nowIso();
  rehearsal.updatedAt = rehearsal.lastOpenedAt;
  currentRehearsalId = rehearsal.id;
  persist();
  showView('training');
  renderTraining();
  byId('trainingHeading').focus();
}

function titleForTask(task, total) {
  if (task.phase === 'learn') return `Veta ${task.range.start + 1} z ${total}`;
  if (task.phase === 'bridge') return `Krátky prechod · ${task.range.start + 1}–${task.range.end + 1}`;
  if (task.phase === 'checkpoint') return `Kontrola doteraz · 1–${task.range.end + 1}`;
  if (task.phase === 'block') return `Súvislý úsek · ${task.range.start + 1}–${task.range.end + 1}`;
  return 'Celá replika';
}

function instructionForTask(task, kind) {
  if (task.display === 'rate') return 'Porovnaj svoj pokus so správnym textom.';
  if (task.display === 'recall') {
    return kind === 'review'
      ? 'Kontrola po odstupe: povedz celú repliku bez predchádzajúceho čítania.'
      : 'Povedz text nahlas spamäti. Potom odkry správne znenie.';
  }
  if (task.phase === 'learn') return 'Prečítaj si vetu. Keď si pripravený, skús ju povedať spamäti.';
  if (task.phase === 'bridge') return 'Prečítaj si prechod. Potom ho povedz v súvislosti.';
  if (task.phase === 'checkpoint') return 'Prepoj doteraz naučenú časť od začiatku. Scénické poznámky sú iba viditeľný kontext.';
  if (task.phase === 'block') return 'Prečítaj si úsek. Potom ho skús povedať bez textu.';
  return 'Prečítaj si repliku. Potom ju povedz celú bez textu.';
}

function renderContext(rehearsal, task) {
  const contextBox = byId('contextBox');
  const previousIndex = task.range.start - 1;
  if (previousIndex < 0 || task.phase === 'all') {
    contextBox.replaceChildren();
    contextBox.classList.add('hidden');
    return;
  }
  const label = element('strong', '', task.phase === 'learn' ? 'Predchádzajúca veta: ' : 'Čo tomu predchádza: ');
  contextBox.replaceChildren(label, document.createTextNode(rehearsal.session.sentences[previousIndex]));
  contextBox.classList.remove('hidden');
}

function renderTraining() {
  const rehearsal = currentRehearsal();
  if (!rehearsal?.session) return showLibrary();
  if (rehearsal.type === 'scene') return renderSceneTraining(rehearsal);

  byId('trainingHeading').textContent = rehearsal.title;
  document.title = `${rehearsal.title} – Replika`;
  byId('sceneScript').classList.add('hidden');
  byId('sentence').classList.remove('hidden');
  byId('trainingMeta').textContent = [rehearsal.play, rehearsal.character, rehearsal.scene].filter(Boolean).join(' · ');
  const finished = rehearsal.session.status === 'done';
  byId('activeTraining').classList.toggle('hidden', finished);
  byId('completionCard').classList.toggle('hidden', !finished);
  if (finished) return renderCompletion(rehearsal);

  const task = getCurrentTask(rehearsal.session);
  byId('statusText').textContent = titleForTask(task, rehearsal.session.sentences.length);
  byId('instruction').textContent = instructionForTask(task, rehearsal.session.kind);
  renderContext(rehearsal, task);

  const covered = Math.max(0, task.knownEnd + 1);
  const percentage = Math.min(100, Math.round((covered / rehearsal.session.sentences.length) * 100));
  byId('coverageText').textContent = `${percentage} %`;
  byId('trainingProgress').value = percentage;

  const isRecall = task.display === 'recall';
  byId('sentence').textContent = isRecall ? maskMemorizedText(task.text, task.hintLevel) : task.text;
  byId('sentence').classList.toggle('masked', isRecall);

  const isRating = task.display === 'rate';
  byId('presentationControls').classList.toggle('hidden', isRating);
  byId('ratingBox').classList.toggle('hidden', !isRating);
  byId('presentationBtn').textContent = isRecall ? 'Odkryť správny text' : 'Skúsiť spamäti';
  byId('hintBtn').disabled = !isRecall || task.hintLevel >= 2;
  byId('backStepBtn').disabled = rehearsal.session.history.length === 0;
  if (isRating) byId('ratingBox').querySelector('button').focus();
}

function sceneInstruction(task, kind) {
  if (task.display === 'rate') return 'Porovnaj svoj pokus so správnym priebehom.';
  if (task.display === 'recall') return kind === 'review'
    ? 'Povedz celú scénu podľa nástupov kolegov.'
    : 'Povedz svoje repliky podľa nástupov kolegov. Potom odkry správny priebeh.';
  if (task.phase === 'learn') return 'Prečítaj si zvýraznenú repliku. Potom ju povedz podľa nástupu kolegu.';
  if (task.phase === 'checkpoint') return 'Prejdi od začiatku doteraz naučenú časť scény.';
  return 'Prejdi celú scénu podľa nástupov kolegov.';
}

function renderSceneScript(rehearsal, task) {
  const script = byId('sceneScript'); script.replaceChildren(); script.classList.remove('hidden');
  const state = rehearsal.session.state;
  for (const [index, entry] of rehearsal.session.entries.entries()) {
    if (entry.type === 'direction') { script.append(element('p', 'scene-direction', entry.stageDirection)); continue; }
    const row = element('article', `scene-line ${entry.speaker === rehearsal.character ? 'scene-own' : 'scene-partner'}`);
    row.dataset.sceneIndex = String(index);
    row.append(element('strong', 'scene-speaker', entry.speaker));
    const text = element('p', 'scene-text');
    const inScope = index <= task.scopeEnd;
    const isOwn = entry.speaker === rehearsal.character;
    const current = index === task.targetIndex;
    const learned = task.learnedIndices.includes(index);
    const inRound = isOwn && task.phase !== 'learn' && inScope;
    const shouldMask = isOwn && (task.phase === 'learn'
      ? (current ? task.display === 'recall' : !learned)
      : (!inScope || task.display === 'recall'));
    if (shouldMask) { text.textContent = maskMemorizedText(entry.text, current ? task.hintLevel : 0); text.classList.add('scene-masked'); }
    else text.textContent = entry.text;
    if (current) row.classList.add('scene-current');
    if (inRound) row.classList.add('scene-round-target');
    row.append(text); script.append(row);
  }
  const target = task.targetIndex ?? task.scopeEnd;
  queueMicrotask(() => script.querySelector(`[data-scene-index="${target}"]`)?.scrollIntoView({ block: 'center', behavior: globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
}

function renderSceneTraining(rehearsal) {
  document.title = `${rehearsal.title} – Replika`;
  const finished = rehearsal.session.status === 'done';
  byId('trainingHeading').textContent = rehearsal.title;
  byId('trainingMeta').textContent = rehearsal.character;
  byId('activeTraining').classList.toggle('hidden', finished); byId('completionCard').classList.toggle('hidden', !finished);
  if (finished) return renderCompletion(rehearsal);
  const task = getCurrentSceneTask(rehearsal.session);
  byId('statusText').textContent = task.phase === 'learn' ? `Replika ${task.learnedIndices.length + 1} z ${task.totalOwn}` : task.phase === 'checkpoint' ? 'Kontrola doteraz' : 'Celá scéna';
  byId('instruction').textContent = sceneInstruction(task, rehearsal.session.kind);
  byId('contextBox').classList.add('hidden'); byId('sentence').classList.add('hidden');
  renderSceneScript(rehearsal, task);
  const percentage = Math.round((task.learnedIndices.length / task.totalOwn) * 100);
  byId('coverageText').textContent = `${percentage} %`; byId('trainingProgress').value = percentage;
  const rating = task.display === 'rate'; byId('presentationControls').classList.toggle('hidden', rating); byId('ratingBox').classList.toggle('hidden', !rating);
  byId('presentationBtn').textContent = task.display === 'recall' ? 'Odkryť správny priebeh' : 'Skúsiť spamäti';
  byId('hintBtn').disabled = task.display !== 'recall' || task.hintLevel >= 2 || task.phase !== 'learn';
  byId('backStepBtn').disabled = rehearsal.session.history.length === 0;
  if (rating) byId('ratingBox').querySelector('button').focus();
}

function saveSessionAndRender() {
  const rehearsal = currentRehearsal();
  if (!rehearsal) return;
  rehearsal.updatedAt = nowIso();
  persist();
  renderTraining();
}

function handleRating(rating) {
  const rehearsal = currentRehearsal();
  if (!rehearsal?.session) return;
  const wasActive = rehearsal.session.status === 'active';
  rehearsal.session = rehearsal.type === 'scene'
    ? rateSceneTask(rehearsal.session, rating)
    : rateCurrentTask(rehearsal.session, rating);
  if (rehearsal.session.state.lastAttemptAssisted) rehearsal.stats.assistedAttempts += 1;
  if (wasActive && rehearsal.session.status === 'done') completeRehearsal(rehearsal);
  saveSessionAndRender();
}

function completeRehearsal(rehearsal) {
  const timestamp = nowIso();
  rehearsal.stats.completedRuns += 1;
  if (rehearsal.session.kind === 'review') {
    rehearsal.status = 'reviewVerified';
    rehearsal.reviewCompletedAt = timestamp;
  } else {
    rehearsal.status = 'completed';
    rehearsal.reviewDueAt = nextLocalDayIso();
    rehearsal.reviewCompletedAt = null;
  }
  rehearsal.updatedAt = timestamp;
}

function renderCompletion(rehearsal) {
  const reviewed = rehearsal.status === 'reviewVerified';
  const label = rehearsal.type === 'scene' ? 'Scéna' : 'Replika';
  byId('completionTitle').textContent = reviewed ? 'Kontrola splnená' : `${label} prejdená`;
  byId('completionText').textContent = reviewed
    ? `Celú ${label.toLowerCase()} si vybavil po časovom odstupe.`
    : `Zajtra sa v knižnici objaví kontrola ${label.toLowerCase()} bez predchádzajúceho čítania.`;
  byId('completionCard').focus();
}

function showLibrary() {
  currentRehearsalId = null;
  showView('library');
  renderLibrary();
}

function returnFromTraining() {
  const rehearsal = currentRehearsal();
  if (rehearsal?.gameId && findGame(rehearsal.gameId)) openGame(rehearsal.gameId);
  else showLibrary();
}

function renderProgress() {
  const summary = summarizeActivity(appData.activity, new Date());
  byId('statsToday').textContent = formatDuration(summary.todaySeconds);
  byId('stats7Days').textContent = formatDuration(summary.last7Seconds);
  byId('stats30Days').textContent = formatDuration(summary.last30Seconds);
  byId('statsAllTime').textContent = formatDuration(summary.allTimeSeconds);
  byId('statsCompleted').textContent = String(
    appData.rehearsals.reduce((sum, item) => sum + item.stats.completedRuns, 0)
  );

  const chart = byId('weekChart');
  chart.replaceChildren();
  const max = Math.max(1, ...summary.days.map(day => day.seconds));
  for (const day of summary.days) {
    const column = element('div', 'day-column');
    const value = element('span', 'day-value', day.seconds ? formatDuration(day.seconds) : '0');
    const barTrack = element('div', 'day-bar-track');
    const bar = element('span', 'day-bar');
    bar.style.height = day.seconds ? `${Math.max(8, (day.seconds / max) * 100)}%` : '2px';
    barTrack.append(bar);
    const label = element('span', 'day-label', new Intl.DateTimeFormat('sk-SK', { weekday: 'short' }).format(day.date).replace('.', ''));
    column.append(value, barTrack, label);
    chart.append(column);
  }

  const statsList = byId('rehearsalStats');
  statsList.replaceChildren();
  if (!appData.rehearsals.length) {
    statsList.append(element('p', 'muted-copy', 'Po pridaní repliky sa tu zobrazí jej čas a pokrytie.'));
  }
  for (const rehearsal of [...appData.rehearsals].sort((a, b) => activitySecondsFor(b.id) - activitySecondsFor(a.id))) {
    const row = element('article', 'rehearsal-stat-row');
    const text = element('div');
    text.append(element('h3', '', rehearsal.title), element('p', '', `${coverageFor(rehearsal)} % pokrytie · ${rehearsal.stats.completedRuns} dokončení`));
    row.append(text, element('strong', '', formatDuration(activitySecondsFor(rehearsal.id))));
    statsList.append(row);
  }
}

function showProgress() {
  currentRehearsalId = null;
  showView('progress');
  renderProgress();
}

function updateTodayTime() {
  const summary = summarizeActivity(appData.activity, new Date());
  byId('todayTime').textContent = `Dnes ${formatDuration(summary.todaySeconds)}`;
}

function downloadBackup(data = appData, prefix = 'replika-backup') {
  const backup = createBackup(data);
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  const date = new Date().toISOString().slice(0, 10);
  link.href = URL.createObjectURL(blob);
  link.download = `${prefix}-${date}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 0);
}

async function importBackupFile(file) {
  try {
    if (file.size > 10 * 1024 * 1024) throw new Error('Backup je väčší než povolených 10 MB.');
    const backup = validateBackup(await file.text());
    const count = backup.data.rehearsals.length;
    const gameCount = backup.data.games.length;
    const confirmed = await askConfirm(
      `Záloha obsahuje ${formatRehearsalCount(count)} a hier: ${gameCount}. Import nahradí celú lokálnu knižnicu aj štatistiky. Pred zmenou sa automaticky stiahne bezpečnostná záloha.`,
      'Nahradiť dáta'
    );
    if (!confirmed) return;
    downloadBackup(appData, 'replika-pred-importom');
    appData = replaceFromBackup(backup);
    appData.rehearsals = appData.rehearsals.map(normalizeRehearsal);
    appData.games = (appData.games ?? []).map(normalizeGame);
    storageHealthy = true;
    currentRehearsalId = null;
    setLibraryMessage('Backup bol obnovený.');
    showLibrary();
  } catch (error) {
    setLibraryMessage(`Import zlyhal: ${error.message}`, true);
    showLibrary();
  }
}

function askConfirm(message, confirmLabel = 'Potvrdiť') {
  const dialog = byId('confirmDialog');
  if (typeof dialog.showModal !== 'function') return Promise.resolve(globalThis.confirm(message));
  byId('confirmMessage').textContent = message;
  byId('confirmAcceptBtn').textContent = confirmLabel;
  dialog.returnValue = 'cancel';
  dialog.showModal();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
  });
}

const tracker = new VisibleActivityTracker({
  onRecord(start, end, rehearsalId) {
    appData.activity = addActivityInterval(appData.activity, start, end, rehearsalId);
    if (rehearsalId) {
      const rehearsal = findRehearsal(rehearsalId);
      if (rehearsal) rehearsal.stats.activeSeconds = activitySecondsFor(rehearsalId);
    }
    persist();
    updateTodayTime();
    if (currentView === 'progress') renderProgress();
  }
});

byId('brandButton').addEventListener('click', showGames);
byId('gamesTabBtn').addEventListener('click', showGames);
byId('memorizerTabBtn').addEventListener('click', () => openMemorizer());
byId('memorizerLibraryBtn').addEventListener('click', () => { activeLibraryTab = 'rehearsal'; setLibraryMessage(); showLibrary(); });
byId('memorizerBackBtn').addEventListener('click', () => {
  const source = memorizerSource;
  if (source?.kind === 'rehearsal') return showLibrary();
  if (!source || source.kind !== 'game') return showGames();
  const game = findGame(source.gameId);
  visibleScriptSectionId = game?.script.speeches.find(speech => speech.id === source.speechId)?.sectionId ?? visibleScriptSectionId;
  openGame(source.gameId);
  requestAnimationFrame(() => byId(`script-speech-${source.speechId}`)?.scrollIntoView({ block: 'center', behavior: 'auto' }));
});
byId('memorizerStartBtn').addEventListener('click', () => {
  const value = byId('memorizerText').value.trim();
  if (!value) { byId('memorizerMessage').textContent = 'Vlož text repliky.'; byId('memorizerText').setAttribute('aria-invalid', 'true'); byId('memorizerText').focus(); return; }
  byId('memorizerText').removeAttribute('aria-invalid');
  if (memorizerSource?.kind === 'game') {
    const game = findGame(memorizerSource.gameId);
    const speech = game?.script.speeches.find(item => item.id === memorizerSource.speechId);
    if (!speech) { byId('memorizerMessage').textContent = 'Replika už nie je v scenári.'; return; }
    const previous = speech.practiceText;
    speech.practiceText = value === speech.text ? undefined : value;
    if (!persist()) { speech.practiceText = previous; byId('memorizerMessage').textContent = 'Text sa nepodarilo uložiť.'; return; }
  } else if (memorizerSource?.kind === 'rehearsal') {
    const rehearsal = findRehearsal(memorizerSource.rehearsalId);
    if (!rehearsal) { byId('memorizerMessage').textContent = 'Text už nie je v knižnici.'; return; }
    const previous = rehearsal.practiceText;
    rehearsal.practiceText = value === rehearsal.text ? undefined : value;
    if (!persist()) { rehearsal.practiceText = previous; byId('memorizerMessage').textContent = 'Text sa nepodarilo uložiť.'; return; }
  } else {
    const previous = appData.memorizerDraft;
    appData.memorizerDraft = value;
    if (!persist()) { appData.memorizerDraft = previous; byId('memorizerMessage').textContent = 'Text sa nepodarilo uložiť.'; return; }
  }
  resetMemorizerReveal();
  memorizerEditing = false;
  byId('memorizerMessage').textContent = '';
  renderMemorizer();
  byId('memorizerLettersBtn').focus({ preventScroll: true });
});
byId('memorizerCancelEditBtn').addEventListener('click', () => { memorizerEditing = false; renderMemorizer(); });
byId('memorizerEditBtn').addEventListener('click', () => {
  memorizerEditing = true;
  byId('memorizerText').value = memorizerText();
  renderMemorizer();
  byId('memorizerText').focus();
});
for (const [id, mode] of [['memorizerLettersBtn', 'letters'], ['memorizerWordsBtn', 'words'], ['memorizerSentencesBtn', 'sentences']]) {
  byId(id).addEventListener('click', () => {
    if (memorizerMode === mode) return;
    memorizerMode = mode;
    resetMemorizerReveal();
    renderMemorizer();
  });
}
const memorizerLines = byId('memorizerLines');
memorizerLines.addEventListener('pointerover', event => {
  if (memorizerMode !== 'sentences') return;
  const word = event.target.closest?.('.memorizer-word');
  if (!word || !memorizerLines.contains(word)) return;
  hoveredMemorizerSentence = word.dataset.sentenceId;
  updateMemorizerSentencePreview();
});
memorizerLines.addEventListener('pointerout', event => {
  if (memorizerMode !== 'sentences') return;
  const word = event.target.closest?.('.memorizer-word');
  if (!word || hoveredMemorizerSentence !== word.dataset.sentenceId) return;
  const nextWord = event.relatedTarget?.closest?.('.memorizer-word');
  if (nextWord?.dataset.sentenceId === hoveredMemorizerSentence) return;
  hoveredMemorizerSentence = null;
  updateMemorizerSentencePreview();
});
memorizerLines.addEventListener('focusin', event => {
  if (memorizerMode !== 'sentences' || !event.target.matches?.('.memorizer-word:focus-visible')) return;
  focusedMemorizerSentence = event.target.dataset.sentenceId;
  updateMemorizerSentencePreview();
});
memorizerLines.addEventListener('focusout', event => {
  if (memorizerMode !== 'sentences' || !event.target.matches?.('.memorizer-word')) return;
  focusedMemorizerSentence = null;
  updateMemorizerSentencePreview();
});
byId('memorizerShowSelect').addEventListener('change', event => {
  if (memorizerMode === 'letters') memorizerLetterCount = Number(event.target.value);
  else memorizerWordPercent = Number(event.target.value);
  memorizerHidden.clear();
  renderMemorizer();
});
byId('memorizerRevealAllBtn').addEventListener('click', () => {
  if (memorizerMode === 'sentences') {
    memorizerRevealedSentences.clear();
    renderMemorizer();
    return;
  }
  if (memorizerAllRevealed || memorizerRevealed.size || memorizerRevealedSentences.size || memorizerRevealedLines.size) {
    resetMemorizerReveal();
  } else memorizerAllRevealed = true;
  renderMemorizer();
});
byId('backFromLibraryBtn').addEventListener('click', () => {
  if (scriptImportState) return closeScriptImport();
  openMemorizer();
});
byId('rehearsalsTabBtn').addEventListener('click', () => { activeLibraryTab = 'rehearsal'; setLibraryMessage(); syncLibraryTabs(); renderLibrary(); });
byId('scenesTabBtn').addEventListener('click', () => { activeLibraryTab = 'scene'; setLibraryMessage(); syncLibraryTabs(); renderLibrary(); });
document.querySelector('.library-tabs').addEventListener('keydown', event => {
  const tabs = [byId('rehearsalsTabBtn'), byId('scenesTabBtn')];
  const index = tabs.indexOf(event.target);
  if (index < 0 || !['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + 1) % tabs.length;
  tabs[next].click();
  tabs[next].focus();
});
byId('newRehearsalBtn').addEventListener('click', () => activeLibraryTab === 'scene' ? openSceneEditor() : openEditor());
byId('emptyAddBtn').addEventListener('click', () => activeLibraryTab === 'scene' ? openSceneEditor() : openEditor());
byId('selectLibraryBtn').addEventListener('click', toggleSelectionMode);
byId('selectAllLibraryBtn').addEventListener('click', toggleSelectAllVisible);
byId('deleteSelectedBtn').addEventListener('click', deleteSelectedRehearsals);
byId('sceneImportBtn').addEventListener('click', openScriptImport);
byId('gamesImportBtn').addEventListener('click', openScriptImport);
byId('emptyGamesImportBtn').addEventListener('click', openScriptImport);
byId('backFromScriptGameBtn').addEventListener('click', showGames);
byId('cancelEditorBtn').addEventListener('click', closeEditor);
byId('rehearsalForm').addEventListener('submit', saveRehearsalFromForm);
byId('cancelSceneEditorBtn').addEventListener('click', closeSceneEditor);
byId('sceneForm').addEventListener('submit', saveSceneFromForm);
byId('sceneText').addEventListener('input', updateScenePreview);
byId('scriptImportFileButton').addEventListener('click', () => byId('scriptImportFile').click());
byId('scriptImportFile').addEventListener('change', async event => {
  const [file] = event.target.files;
  if (!file) return;
  try {
    prepareScriptImport(await readDocxParagraphs(file), file.name);
    setLibraryMessage('DOCX je pripravený. Vyber svoju postavu.');
  } catch (error) {
    setLibraryMessage(`DOCX sa nepodarilo načítať: ${error.message}`, true);
  }
  event.target.value = '';
});
byId('scriptImportCharacter').addEventListener('change', () => {
  renderScriptImportPreview();
});
byId('addImportDayOffBtn').addEventListener('click', () => { const date = byId('scriptImportDayOff').value; if (!scriptImportState || !date || scriptImportState.daysOff.includes(date)) return; scriptImportState.daysOff.push(date); scriptImportState.daysOff.sort(); byId('scriptImportDayOff').value = ''; renderImportDaysOff(); });
byId('confirmScriptImportBtn').addEventListener('click', confirmScriptImport);
byId('toggleAllScriptLinesBtn').addEventListener('click', () => { allScriptLinesRevealed = !allScriptLinesRevealed; if (!allScriptLinesRevealed) revealedScriptSpeechIds.clear(); renderScriptGame(true); });
byId('goToTodayTargetBtn').addEventListener('click', () => {
  const game = findGame(currentGameId); const target = game?.dailyTargets?.[localDateKey()];
  const id = target?.speechIds.find(speechId => !game.script.speeches.find(speech => speech.id === speechId)?.learnedAt) ?? target?.speechIds[0];
  const sectionId = game?.script.speeches.find(speech => speech.id === id)?.sectionId;
  if (sectionId && sectionId !== visibleScriptSectionId) {
    visibleScriptSectionId = sectionId;
    renderScriptGame();
  }
  requestAnimationFrame(() => {
    const node = id ? byId(`script-speech-${id}`) : byId('scriptTodayPanel');
    node?.scrollIntoView({ block: 'center', behavior: globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    node?.focus?.({ preventScroll: true });
  });
});
byId('scriptSectionSelect').addEventListener('change', event => {
  if (!event.target.value || event.target.value === visibleScriptSectionId) return;
  visibleScriptSectionId = event.target.value;
  renderScriptGame();
  requestAnimationFrame(() => byId('scriptDocument').scrollIntoView({ block: 'start', behavior: 'auto' }));
});
byId('scriptGameDeadline').addEventListener('change', event => {
  const game = findGame(currentGameId); if (!game || !event.target.value) return;
  game.deadline = event.target.value; game.updatedAt = nowIso(); persist(); renderScriptGame(true);
});
byId('addScriptGameDayOffBtn').addEventListener('click', () => {
  const game = findGame(currentGameId); const input = byId('scriptGameDayOff'); const date = input.value;
  if (!game || !date || game.daysOff.includes(date)) return;
  game.daysOff.push(date); game.daysOff.sort(); game.updatedAt = nowIso(); input.value = ''; persist(); renderScriptGame(true);
});

document.addEventListener('click', event => {
  closeMenusOutside(document, event.target);
});

byId('pasteTextBtn').addEventListener('click', async () => {
  try {
    byId('rehearsalText').value = await navigator.clipboard.readText();
    byId('rehearsalText').focus();
  } catch {
    setLibraryMessage('Prehliadač nepovolil vloženie. Použi príkaz Vložiť v zariadení.', true);
  }
});
byId('pasteSceneBtn').addEventListener('click', async () => {
  try { byId('sceneText').value = await navigator.clipboard.readText(); updateScenePreview(); byId('sceneText').focus(); }
  catch { setLibraryMessage('Prehliadač nepovolil vloženie. Použi príkaz Vložiť v zariadení.', true); }
});

byId('exportBtn').addEventListener('click', () => {
  downloadBackup();
  byId('appMenu').removeAttribute('open');
  setAppStatus('Záloha bola pripravená na stiahnutie.');
});
byId('importBtn').addEventListener('click', () => {
  byId('appMenu').removeAttribute('open');
  byId('importFile').click();
});
byId('resetAppBtn').addEventListener('click', async () => {
  byId('appMenu').removeAttribute('open');
  const confirmed = await askConfirm(
    'Vymazať všetky hry, samostatné texty, progres a nastavenia v tomto prehliadači? Túto akciu nemožno vrátiť späť bez exportovanej zálohy.',
    'Vymazať všetko'
  );
  if (!confirmed) return;
  clearAppData(globalThis.localStorage);
  globalThis.location.reload();
});
byId('importFile').addEventListener('change', async event => {
  const [file] = event.target.files;
  if (file) await importBackupFile(file);
  event.target.value = '';
});

byId('backToLibraryBtn').addEventListener('click', returnFromTraining);
byId('restartTrainingBtn').addEventListener('click', () => confirmRestart(currentRehearsalId));
byId('completionLibraryBtn').addEventListener('click', returnFromTraining);
byId('completionRestartBtn').addEventListener('click', () => openRehearsal(currentRehearsalId, true));

byId('presentationBtn').addEventListener('click', () => {
  const rehearsal = currentRehearsal();
  if (!rehearsal) return;
  rehearsal.session = rehearsal.type === 'scene' ? advanceScenePresentation(rehearsal.session) : advancePresentation(rehearsal.session);
  saveSessionAndRender();
});
byId('hintBtn').addEventListener('click', () => {
  const rehearsal = currentRehearsal();
  if (!rehearsal) return;
  rehearsal.session = rehearsal.type === 'scene' ? giveSceneHint(rehearsal.session) : giveHint(rehearsal.session);
  saveSessionAndRender();
});
byId('backStepBtn').addEventListener('click', () => {
  const rehearsal = currentRehearsal();
  if (!rehearsal) return;
  rehearsal.session = rehearsal.type === 'scene' ? goBackScene(rehearsal.session) : goBack(rehearsal.session);
  saveSessionAndRender();
});
byId('repeatSegmentBtn').addEventListener('click', () => {
  const rehearsal = currentRehearsal();
  if (!rehearsal) return;
  rehearsal.session = rehearsal.type === 'scene' ? repeatSceneTask(rehearsal.session) : repeatCurrentTask(rehearsal.session);
  saveSessionAndRender();
});
for (const button of document.querySelectorAll('[data-rating]')) {
  button.addEventListener('click', () => handleRating(button.dataset.rating));
}

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !byId('confirmDialog').open) {
    const menu = document.activeElement?.closest('details.app-menu[open], details.card-menu[open]')
      ?? document.querySelector('details.app-menu[open], details.card-menu[open]');
    if (menu) { menu.removeAttribute('open'); menu.querySelector('summary')?.focus(); event.preventDefault(); return; }
  }
  if (currentView !== 'training') return;
  if (['TEXTAREA', 'INPUT', 'BUTTON', 'SUMMARY'].includes(document.activeElement?.tagName)) return;
  const rehearsal = currentRehearsal();
  if (!rehearsal?.session || rehearsal.session.status === 'done') return;
  const task = rehearsal.type === 'scene' ? getCurrentSceneTask(rehearsal.session) : getCurrentTask(rehearsal.session);
  if (event.code === 'Space' && task.display !== 'rate') {
    event.preventDefault();
    rehearsal.session = rehearsal.type === 'scene' ? advanceScenePresentation(rehearsal.session) : advancePresentation(rehearsal.session);
    saveSessionAndRender();
  } else if (task.display === 'rate') {
    const ratings = { '1': 'bad', '2': 'almost', '3': 'good' };
    if (ratings[event.key]) handleRating(ratings[event.key]);
  }
});

window.addEventListener('pagehide', () => {
  if (globalThis.localStorage?.getItem(APP_STORAGE_KEY) !== null) persist();
});
window.addEventListener('pageshow', () => tracker.start());

refreshReviewStatuses();
renderGames();
tracker.start();

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('./sw.js?v=45', { updateViaCache: 'none' }).catch(() => {});
}
