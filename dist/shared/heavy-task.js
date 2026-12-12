// A single heavy worker task per tab, shared across cached tool pages.
let owner = null;
export function acquireHeavyTask(label) {
  if (owner) { const error = new Error('busy'); error.code = 'busy'; throw error; }
  const task = { label };
  owner = task;
  return () => { if (owner === task) owner = null; };
}
