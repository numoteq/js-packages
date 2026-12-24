import { getRequestContext } from "emdash";
import type { Kysely } from "kysely";

// EmDash's database: the request's own, else the site's, which a test puts here.
export const database: { db: Kysely<never> | undefined } = { db: undefined };

export const getDb = async () => getRequestContext()?.db ?? database.db;
