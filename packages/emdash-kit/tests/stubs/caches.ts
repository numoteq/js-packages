// The Workers Cache API, always missing.
Object.assign(globalThis, {
	caches: { default: { match: async () => undefined, put: async () => undefined } },
});
