// EmDash's image endpoint: answers with the query it would transform.
export const GET = ({ request }: { request: Request }) =>
	new Response(new URL(request.url).search, { status: 200 });
