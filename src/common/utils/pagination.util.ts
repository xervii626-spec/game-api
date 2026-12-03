export type PaginationInput = {
  page?: number | string;
  limit?: number | string;
};

export type PaginationMeta = {
  page: number;
  limit: number;
  skip: number;
};

/** Clamp page/limit for list endpoints. Default limit 20, max 100. */
export function parsePagination(
  input: PaginationInput = {},
  defaults: { page?: number; limit?: number; maxLimit?: number } = {},
): PaginationMeta {
  const maxLimit = defaults.maxLimit ?? 100;
  const defaultLimit = defaults.limit ?? 20;
  const defaultPage = defaults.page ?? 1;

  const page = Math.max(
    1,
    Number.isFinite(Number(input.page)) ? Number(input.page) : defaultPage,
  );
  const rawLimit = Number.isFinite(Number(input.limit))
    ? Number(input.limit)
    : defaultLimit;
  const limit = Math.min(Math.max(rawLimit, 1), maxLimit);
  return { page, limit, skip: (page - 1) * limit };
}
