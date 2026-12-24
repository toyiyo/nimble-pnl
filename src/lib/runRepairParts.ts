export interface RepairPart {
  moved: number;
  remaining: number;
  next_token: string;
}

/**
 * Runs all parts of a repair that the owner confirmed. Each part gives the
 * token of the next part. If a different user changes the books, the token is
 * old and the next part fails.
 */
export async function runRepairParts(
  previewToken: string,
  runPart: (token: string) => Promise<RepairPart>,
): Promise<number> {
  let token = previewToken;
  let total = 0;
  for (;;) {
    let part: RepairPart;
    try {
      part = await runPart(token);
    } catch (error) {
      if (total === 0) throw error;
      const reason = (error as { message?: string }).message ?? 'Unknown error';
      throw new Error(`${total} are complete. Then the change stopped: ${reason}`);
    }
    total += part.moved;
    // A part that moves nothing must also stop the loop.
    if (part.remaining === 0 || part.moved === 0) return total;
    token = part.next_token;
  }
}
