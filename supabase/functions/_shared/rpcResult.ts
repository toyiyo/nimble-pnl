/** The result of one database call in a worker with injected dependencies. */
export interface RpcResult<T> {
  data: T | null;
  error: { message: string } | null;
}
