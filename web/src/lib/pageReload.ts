// An object so tests can replace the reload, which jsdom does not allow.
export const pageReload = { run: () => window.location.reload() };
