/** Cancel the subprocess as well as ignoring a response already in transit. */
export function startRead<T>(run: (token: string) => Promise<T>, success: (value: T) => void,
  failure: (error: unknown) => void, finish?: () => void) {
  const token = crypto.randomUUID();
  let pending = true;
  void run(token).then(value => { if (pending) success(value); }, error => {
    if (pending) failure(error);
  }).finally(() => { if (pending) finish?.(); pending = false; });
  return () => {
    if (pending) void window.warden.cancelRead(token);
    pending = false;
  };
}
