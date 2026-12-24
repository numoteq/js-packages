// The site's own request handler; a test puts its site here.
export const site: { handle: (request: Request) => Promise<Response> } = {
	handle: async () => new Response(null, { status: 404 }),
};

export default { fetch: (request: Request) => site.handle(request) };
