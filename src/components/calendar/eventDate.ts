import { format } from "date-fns";
import { ptBR } from "date-fns/locale";

/**
 * Datas de evento de DIA INTEIRO são literais ("2026-12-15"), não instantes.
 *
 * Passar por `new Date()` entende como meia-noite **UTC** — em São Paulo são
 * 21h do dia ANTERIOR, e o evento aparece na data errada. A grade do
 * calendário já usa `getTaskGridDateKey()` pelo mesmo motivo; aqui é a vez da
 * exibição dentro do popover.
 */
const DATA_CRUA = /^(\d{4})-(\d{2})-(\d{2})/;

/** Partes (ano, mês, dia) do prefixo literal de um evento de dia inteiro. */
function partesDaDataCrua(startTime: string): { ano: number; mes: number; dia: number } | null {
  const m = DATA_CRUA.exec(startTime.trim());
  if (!m) return null;
  return { ano: Number(m[1]), mes: Number(m[2]), dia: Number(m[3]) };
}

/**
 * Data do evento, pronta pra exibir.
 *
 * Evento de dia inteiro usa o prefixo literal, montado em UTC ao meio-dia
 * (nunca atravessa a virada do dia). Evento com horário usa o instante.
 */
export function formatarDataDoEvento(
  startTime: string,
  isAllDay: boolean,
  padrao = "EEEE, d 'de' MMMM"
): string {
  if (!startTime) return "";
  if (isAllDay) {
    const partes = partesDaDataCrua(startTime);
    if (!partes) return "";
    // Meio-dia em UTC: a data exibida é a mesma em qualquer fuso.
    const data = new Date(Date.UTC(partes.ano, partes.mes - 1, partes.dia, 12));
    return format(data, padrao, { locale: ptBR });
  }
  return format(new Date(startTime), padrao, { locale: ptBR });
}

/**
 * Início/fim no formato do `<input type="datetime-local">` (sem fuso — o input
 * é local por definição).
 *
 * Para evento de dia inteiro não há hora: devolve o dia certo com 00:00, pra
 * troca de formato não escorregar o dia.
 */
export function toLocalDatetimeInput(iso: string, isAllDay: boolean): string {
  if (!iso) return "";
  if (isAllDay) {
    const partes = partesDaDataCrua(iso);
    if (!partes) return "";
    const { ano, mes, dia } = partes;
    return `${ano}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}T00:00`;
  }
  try {
    return format(new Date(iso), "yyyy-MM-dd'T'HH:mm");
  } catch {
    return "";
  }
}
