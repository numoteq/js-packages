export const env: Record<string, unknown> = {
	EMDASH_ENCRYPTION_KEY: "test-key",
	CF_VERSION_METADATA: { id: "version-1", tag: "", timestamp: "2026-12-07T00:00:00.000Z" },
};

export const waitUntil = (promise: Promise<unknown>) => void promise;
