/** Speech recognition sometimes returns a whole phrase without spaces. */
export function isGlued(text: string) {
  return /[\p{L}\d]{22,}/u.test(text) || (!/\s/.test(text.trim()) && /[\p{L}\d]{8,}/u.test(text));
}

const vocabulary = new Set(`какой какая какие какое когда сколько что у меня мой моя мои моего мне я это сегодня вчера завтра позавчера послезавтра сейчас
день дня дней цикл цикла циклу цикле фаза фазу фазы пмс овуляция овуляцию овуляции будет будут был была были есть идет идут идёт
месячные месячных месячными менструация менструацию менструации менструаций критические следующие следующая придут придет придёт ожидать ждать
начались начался началась начинаются пришли пошли закончились закончилась кончились прошли задержка задержки задерживаются
отметь отметить отметку отметки отметка поставь поставить добавь добавить запиши записать сними снять убери убрать удали удалить отмени отменить сотри очисти
ошиблась не нет а и в во с со по до за на из для о об про ли уже еще ещё опять только пожалуйста привет скажи покажи напомни
перенеси перенести сдвинь
назад неделю недели недель один два две три четыре пять шесть семь
понедельник понедельника вторник вторника среду среда среды четверг четверга пятницу пятница пятницы субботу суббота субботы воскресенье воскресенья
января февраля марта апреля мая июня июля августа сентября октября ноября декабря`.split(/\s+/));
const longest = Math.max(...[...vocabulary].map(word => word.length));

/** The cheapest split of one letter run: known words are cheap, unknown letters stay together. */
function split(run: string) {
  const lower = run.toLocaleLowerCase('ru');
  type State = { cost: number; from: number; unknown: boolean };
  const best: State[] = [{ cost: 0, from: 0, unknown: false }];
  for (let end = 1; end <= run.length; end++) {
    const before = best[end - 1];
    let state: State = { cost: before.cost + (before.unknown ? 1 : 4), from: before.unknown ? before.from : end - 1, unknown: true };
    for (let from = Math.max(0, end - longest); from < end; from++) {
      const cost = best[from].cost + (end - from === 1 ? 2 : 1);
      if (vocabulary.has(lower.slice(from, end)) && cost <= state.cost) state = { cost, from, unknown: false };
    }
    best.push(state);
  }
  const parts: string[] = [];
  for (let end = run.length; end > 0; end = best[end].from) parts.unshift(run.slice(best[end].from, end));
  return parts.join(' ');
}

/** Restores spaces around the words used in phrases about the cycle, without any external service. */
export function separateKnownWords(text: string) {
  return text.replace(/(\p{L})(?=\d)|(\d)(?=\p{L})/gu, '$1$2 ').replace(/([,;!?])(?=\p{L})/gu, '$1 ').replace(/\p{L}{6,}/gu, split);
}

/** True when the texts differ only in spacing, so a language model could not change the words. */
export const sameLetters = (a: string, b: string) => a.replace(/\s+/g, '') === b.replace(/\s+/g, '');
