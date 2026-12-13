/**
 * Локальное хранилище шлюза: только то, чего нет в MyDoc (учётные данные входа, сессии, коды,
 * локальные протоколы, шаги плана, офферы окон). Медицинскую базу не дублируем.
 *
 * В Node данные сохраняются в JSON-файл (`gateway/data/store.json`, в .gitignore), чтобы демо
 * переживало перезапуск. В пилоте здесь будет БД MyDoc или Redis — интерфейс тот же.
 */

export type Collection = Record<string, unknown>;

export interface Persistence {
  load(): Record<string, Collection> | null;
  save(data: Record<string, Collection>): void;
}

export class Store {
  private data: Record<string, Collection>;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly persistence?: Persistence) {
    this.data = persistence?.load() ?? {};
  }

  private col(name: string): Collection {
    return (this.data[name] ??= {});
  }

  get<T>(collection: string, key: string): T | undefined {
    return this.col(collection)[key] as T | undefined;
  }

  set<T>(collection: string, key: string, value: T): void {
    this.col(collection)[key] = value;
    this.flush();
  }

  delete(collection: string, key: string): void {
    delete this.col(collection)[key];
    this.flush();
  }

  values<T>(collection: string): T[] {
    return Object.values(this.col(collection)) as T[];
  }

  /** Удаляет записи, для которых predicate вернул true. */
  prune<T>(collection: string, predicate: (v: T, key: string) => boolean): number {
    const c = this.col(collection);
    let n = 0;
    for (const [k, v] of Object.entries(c)) {
      if (predicate(v as T, k)) {
        delete c[k];
        n++;
      }
    }
    if (n) this.flush();
    return n;
  }

  /** Записать на диск сейчас: при остановке процесса отложенная запись (200 мс) иначе потеряется. */
  flushNow(): void {
    if (!this.persistence) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.persistence.save(this.data);
  }

  private flush() {
    if (!this.persistence || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.persistence!.save(this.data);
    }, 200);
  }
}
