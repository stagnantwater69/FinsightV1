/** Recorded so tests can assert what was copied without a device clipboard. */
export const copied = [];

export async function setStringAsync(text) {
  copied.push(text);
  return true;
}

export default { setStringAsync, copied };
