/**
 * Очередь по ключу внутри одного экземпляра шлюза.
 *
 * Проверка журнала MyDoc перед записью сама по себе не спасает от двух одновременных запросов:
 * оба ждут ответа MyDoc, оба видят «записи нет», оба записывают. В Durable Object и в Node это
 * один процесс, поэтому достаточно выстроить такие запросы в очередь по ключу (пациент + слот,
 * телефон гостя): второй начнёт проверку, когда первый уже записал.
 *
 * Между двумя разными шлюзами (облако и резервный) очередь не общая. Поэтому резервный шлюз
 * включается только вместо основного, а не рядом с ним (docs/DEPLOY.md).
 */
export class KeyedLock {
  private readonly tails = new Map<string, Promise<unknown>>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => undefined);
    this.tails.set(key, tail);
    try {
      return await next;
    } finally {
      // Ключ удаляем, только если за нами никто не встал.
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }

  get size() {
    return this.tails.size;
  }
}
