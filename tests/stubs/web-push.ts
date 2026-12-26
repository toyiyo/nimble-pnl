/** Vite cannot resolve the Deno specifier `npm:web-push`. Tests mock this module. */
export function setVapidDetails(): void {}

export async function sendNotification(): Promise<void> {
  throw new Error('mock sendNotification in the test');
}
