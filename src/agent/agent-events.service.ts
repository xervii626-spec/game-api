import { Injectable } from '@nestjs/common';
import { Observable, Subject } from 'rxjs';
import { filter, map } from 'rxjs/operators';
import { PrismaService } from '../prisma/prisma.service';
import { createOpaqueToken, hashToken } from '../common/utils/token-hash.util';

export type AgentBigWinPayload = {
  id: number;
  playerId: number;
  username: string;
  nickname: string;
  amountMmk: string;
  thresholdMmk: string;
  gameId: number | null;
  gameName?: string | null;
};

export type AgentRealtimeEvent = {
  type: 'payment' | 'activity' | 'big_win';
  action?: string;
  at: string;
  audienceAgentIds: number[];
  payload?: AgentBigWinPayload;
};

type SseTicket = {
  hash: string;
  agentId: number;
  expiresAt: number;
};

@Injectable()
export class AgentEventsService {
  private readonly subject = new Subject<AgentRealtimeEvent>();
  private readonly tickets = new Map<string, SseTicket>();
  /** agentId → parentId (null = master / no parent) */
  private readonly parentCache = new Map<number, number | null>();
  private activityTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingActivityAudience = new Set<number>();
  private pendingActivityAction: string | null = null;

  constructor(private readonly prisma: PrismaService) {}

  issueSseTicket(agentId: number, ttlSec = 60): { ticket: string; expiresAt: string } {
    this.pruneTickets();
    const ticket = createOpaqueToken(32);
    const expiresAtMs = Date.now() + ttlSec * 1000;
    this.tickets.set(hashToken(ticket), {
      hash: hashToken(ticket),
      agentId,
      expiresAt: expiresAtMs,
    });
    return { ticket, expiresAt: new Date(expiresAtMs).toISOString() };
  }

  consumeSseTicket(ticket: string): { agentId: number } | null {
    this.pruneTickets();
    const key = hashToken(ticket);
    const row = this.tickets.get(key);
    if (!row) return null;
    if (row.expiresAt < Date.now()) {
      this.tickets.delete(key);
      return null;
    }
    return { agentId: row.agentId };
  }

  private pruneTickets() {
    const now = Date.now();
    for (const [k, v] of this.tickets) {
      if (v.expiresAt < now) this.tickets.delete(k);
    }
  }

  /** Owning agent + master parent (if sub). */
  async audienceForPlayerAgent(
    agentId: number | null | undefined,
  ): Promise<number[]> {
    if (!agentId) return [];
    if (!this.parentCache.has(agentId)) {
      const agent = await this.prisma.adminUser.findUnique({
        where: { id: agentId },
        select: { parentId: true },
      });
      this.parentCache.set(agentId, agent?.parentId ?? null);
    }
    const parentId = this.parentCache.get(agentId) ?? null;
    return parentId ? [agentId, parentId] : [agentId];
  }

  /** Instant payment push to master + requester. */
  emitPayment(audienceAgentIds: number[], action = 'payment') {
    const unique = [...new Set(audienceAgentIds.filter((id) => id > 0))];
    if (!unique.length) return;
    this.subject.next({
      type: 'payment',
      action,
      at: new Date().toISOString(),
      audienceAgentIds: unique,
    });
  }

  /** Big win to owning agent (+ master if sub). */
  emitBigWin(audienceAgentIds: number[], payload: AgentBigWinPayload) {
    const unique = [...new Set(audienceAgentIds.filter((id) => id > 0))];
    if (!unique.length) return;
    this.subject.next({
      type: 'big_win',
      action: 'big_win',
      at: new Date().toISOString(),
      audienceAgentIds: unique,
      payload,
    });
  }

  /**
   * Batched bet/win activity push (≈1.5s) so RGS bursts don't flood agents.
   * Resolves owning agent + master from player.agentId.
   */
  async emitActivityForPlayerAgent(
    agentId: number | null | undefined,
    action = 'transaction',
  ) {
    const audience = await this.audienceForPlayerAgent(agentId);
    if (!audience.length) return;
    for (const id of audience) this.pendingActivityAudience.add(id);
    this.pendingActivityAction = action;
    if (this.activityTimer) return;
    this.activityTimer = setTimeout(() => {
      const ids = [...this.pendingActivityAudience];
      this.pendingActivityAudience.clear();
      const a = this.pendingActivityAction ?? 'transaction';
      this.pendingActivityAction = null;
      this.activityTimer = null;
      if (!ids.length) return;
      this.subject.next({
        type: 'activity',
        action: a,
        at: new Date().toISOString(),
        audienceAgentIds: ids,
      });
    }, 1500);
  }

  streamForAgent(agentId: number): Observable<MessageEvent> {
    return this.subject.asObservable().pipe(
      filter((ev) => ev.audienceAgentIds.includes(agentId)),
      map(
        (payload) =>
          ({
            data: {
              type: payload.type,
              action: payload.action,
              at: payload.at,
              payload: payload.payload,
            },
          }) as MessageEvent,
      ),
    );
  }
}
