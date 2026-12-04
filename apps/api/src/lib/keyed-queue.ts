/**
 * Fila por chave: tarefas com a mesma chave rodam uma de cada vez, na ordem em que chegaram; chaves
 * diferentes seguem em paralelo. Ex.: duas mensagens seguidas do mesmo contato não são processadas ao
 * mesmo tempo (o que duplicaria o cadastro ou disputaria a mesma automação).
 */
const tails = new Map<string, Promise<unknown>>();

export function serializeByKey<T>(key: string, task: () => Promise<T>): Promise<T> {
  const prev = tails.get(key) ?? Promise.resolve();
  const run = prev.then(task, task);
  const tail = run.catch(() => undefined);
  tails.set(key, tail);
  void tail.then(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });
  return run;
}
