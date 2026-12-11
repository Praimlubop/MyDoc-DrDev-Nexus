/** Конверт ответов и единая обработка ошибок шлюза. */
import type { ApiErrorBody, ApiErrorCode, DataSource, Envelope } from '../../../contracts/api.ts';
import { MyDocError } from '../mydoc/client.ts';

export function envelope<T>(
  data: T,
  meta: { source: DataSource; tenantId?: string; branchId?: number; nextCursor?: string | null },
): Envelope<T> {
  return { data, meta: { ...meta, generatedAt: new Date().toISOString() } };
}

export class GatewayError extends Error {
  constructor(
    public readonly code: ApiErrorCode,
    public readonly status: number,
    public readonly userMessage: string,
    public readonly retryable = false,
  ) {
    super(userMessage);
  }
}

export const forbidden = () => new GatewayError('FORBIDDEN', 403, 'Нет доступа к этим данным.');
export const notFound = (message = 'Данные не найдены.') => new GatewayError('NOT_FOUND', 404, message);
export const badRequest = (msg: string) => new GatewayError('VALIDATION', 400, msg);

/** Перевод ошибок MyDoc в понятные пользователю. Текст MyDoc наружу не уходит. */
export function fromMyDoc(e: MyDocError): GatewayError {
  switch (e.kind) {
    case 'slot_taken':
      return new GatewayError('SLOT_TAKEN', 409, 'Это время только что заняли. Выберите другое.');
    case 'no_window':
      return new GatewayError('SLOT_TAKEN', 409, 'Это время уже недоступно. Выберите другое.');
    case 'busy':
      return new GatewayError('CONFLICT', 409, 'Расписание врача сейчас обновляется. Повторите через пару секунд.', true);
    case 'blacklisted':
      return new GatewayError('BLACKLISTED', 403, 'Онлайн-запись недоступна. Позвоните в клинику, вам помогут записаться.');
    case 'no_online_access':
      return new GatewayError('NO_ONLINE_ACCESS', 403, 'Онлайн-запись для вас отключена. Позвоните в клинику.');
    case 'forbidden':
      return forbidden();
    case 'not_found':
      return notFound();
    case 'validation':
      return new GatewayError('VALIDATION', 400, 'Проверьте введённые данные.');
    case 'auth':
      return new GatewayError('UPSTREAM', 502, 'Клиника временно недоступна. Попробуйте позже.', true);
    default:
      return new GatewayError('UPSTREAM', 502, 'Клиника не ответила. Попробуйте ещё раз.', true);
  }
}

export function errorBody(e: GatewayError, correlationId: string): ApiErrorBody {
  return { error: { code: e.code, message: e.userMessage, retryable: e.retryable, correlationId } };
}
