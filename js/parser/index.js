// Veřejné rozhraní parseru. Funkce přijímají DOM dokument (Document),
// takže stejný kód běží v prohlížeči (DOMParser) i v testech (linkedom).

export { parseInfo, classifyType, detectTnr } from './info.js';
export {
  parseStartList, parseRanking, parsePairings, parseTeamList,
  parseTeamPairings, parseBoardPairings, parseBoardList, parseClubRanking, parseTeamComposition, detectPageKind, parseTiebreakLegend,
} from './tables.js';
export { fmtPoints, parseNum, parseResult } from './dom.js';
