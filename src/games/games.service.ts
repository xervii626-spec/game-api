import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';

type CacheEntry = { expiresAt: number; data: unknown };

@Injectable()
export class GamesService {
  private readonly logger = new Logger(GamesService.name);
  private readonly cache = new Map<string, CacheEntry>();

  constructor(private readonly config: ConfigService) {}

  health() {
    return { module: 'games', status: 'ok' };
  }

  async getGames(query: Record<string, string | undefined>) {
    const partnerId = String(this.config.get<number>('operatorId') ?? '');
    const base =
      this.config.get<string>('cmsGamesUrl') ??
      'https://www.cmsbetconstruct.com/casino/getGames';

    // CMS getGames often fails (status -1, empty games) when limit is too high.
    const rawLimit = Number(query.limit ?? 30);
    const limit = String(
      Number.isFinite(rawLimit)
        ? Math.min(Math.max(Math.trunc(rawLimit), 1), 30)
        : 30,
    );

    const params: Record<string, string> = {
      partner_id: query.partner_id || partnerId,
      offset: query.offset ?? '0',
      limit,
    };
    if (query.category) params.category = query.category;
    if (query.provider) params.Provider = query.provider;
    if (query.search) params.search = query.search;
    if (query.count) params.count = query.count;
    if (query.is_mobile) params.is_mobile = query.is_mobile;
    if (query.game_id) params.game_id = query.game_id;

    const cacheKey = `games:${JSON.stringify(params)}`;
    return this.cached(cacheKey, () => this.fetchJson(base, params));
  }

  /**
   * Memory-only name lookup — never hits CMS.
   * Use on hot RGS win path; cold miss → backfill via resolveGameName.
   */
  peekCachedGameName(
    gameId: number | string | null | undefined,
  ): string | null {
    if (gameId == null || gameId === '') return null;
    const id = String(gameId).trim();
    if (!id) return null;
    const hit = this.cache.get(`game-name:${id}`);
    if (!hit || hit.expiresAt <= Date.now()) return null;
    return typeof hit.data === 'string' ? hit.data : null;
  }

  /**
   * Resolve a CMS game display name by provider/CMS game id.
   * Cached; returns null when CMS has no match.
   */
  async resolveGameName(gameId: number | string | null | undefined): Promise<string | null> {
    if (gameId == null || gameId === '') return null;
    const id = String(gameId).trim();
    if (!id) return null;

    const cacheKey = `game-name:${id}`;
    const ttl = (this.config.get<number>('gamesCacheTtlSec') ?? 300) * 1000;
    const hit = this.cache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return typeof hit.data === 'string' ? hit.data : null;
    }

    try {
      const raw = await this.getGames({ game_id: id, limit: '5' });
      const name = extractGameName(raw, id);
      this.cache.set(cacheKey, {
        data: name,
        expiresAt: Date.now() + ttl,
      });
      return name;
    } catch (e) {
      this.logger.warn(
        `resolveGameName(${id}) failed: ${e instanceof Error ? e.message : String(e)}`,
      );
      return null;
    }
  }

  async getOptions(query: Record<string, string | undefined>) {
    const partnerId = String(this.config.get<number>('operatorId') ?? '');
    const base =
      this.config.get<string>('cmsOptionsUrl') ??
      'https://www.cmsbetconstruct.com/casino/getOptions';

    const params: Record<string, string> = {
      partner_id: query.partner_id || partnerId,
    };
    if (query.is_mobile) params.is_mobile = query.is_mobile;

    const cacheKey = `options:${JSON.stringify(params)}`;
    return this.cached(cacheKey, () => this.fetchJson(base, params));
  }

  private async cached(key: string, loader: () => Promise<unknown>) {
    const ttl = (this.config.get<number>('gamesCacheTtlSec') ?? 300) * 1000;
    const hit = this.cache.get(key);
    if (hit && hit.expiresAt > Date.now()) {
      return { cached: true, data: hit.data };
    }
    const data = await loader();
    this.cache.set(key, { data, expiresAt: Date.now() + ttl });
    return { cached: false, data };
  }

  private async fetchJson(url: string, params: Record<string, string>) {
    try {
      const res = await axios.get(url, { params, timeout: 15000 });
      return res.data;
    } catch (e) {
      this.logger.warn(`CMS fetch failed: ${url}`);
      throw e;
    }
  }
}

function extractGameName(raw: unknown, wantedId: string): string | null {
  const root = asRecord(raw);
  // getGames wraps as { cached, data } from this service
  const payload = asRecord(root?.data) ?? root;
  const gamesNode =
    payload?.games ??
    payload?.Games ??
    payload?.items ??
    payload?.Items ??
    payload?.list ??
    payload;

  const list: unknown[] =
    asArray(gamesNode) ??
    (asRecord(gamesNode) ? Object.values(asRecord(gamesNode)!) : []);
  if (!list.length) return null;

  for (const item of list) {
    const row = asRecord(item);
    if (!row) continue;
    const ids = [
      row.extearnal_game_id,
      row.external_game_id,
      row.game_id,
      row.id,
    ]
      .map((v) => (v == null ? '' : String(v).trim()))
      .filter(Boolean);
    if (!ids.includes(wantedId) && list.length > 1) continue;
    const name =
      pickString(row, ['name', 'game_name', 'title', 'gameName']) ||
      pickString(row, ['Name', 'Title']);
    if (name) return name.slice(0, 120);
  }

  // Single-result fallback when CMS filtered by game_id
  if (list.length === 1) {
    const row = asRecord(list[0]);
    const name =
      pickString(row, ['name', 'game_name', 'title', 'gameName']) ||
      pickString(row, ['Name', 'Title']);
    if (name) return name.slice(0, 120);
  }
  return null;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function asArray(v: unknown): unknown[] | null {
  return Array.isArray(v) ? v : null;
}

function pickString(
  row: Record<string, unknown> | null | undefined,
  keys: string[],
): string | null {
  if (!row) return null;
  for (const key of keys) {
    const v = row[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return null;
}
