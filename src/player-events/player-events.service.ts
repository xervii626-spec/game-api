import { Injectable } from '@nestjs/common';
import { Observable, Subject } from 'rxjs';
import { filter, map } from 'rxjs/operators';
import { createOpaqueToken, hashToken } from '../common/utils/token-hash.util';

export type PlayerPaymentStatusPayload = {
  id: number;
  type: string;
  status: string;
  amountMmk: string;
  amountUsd: string;
};

export type PlayerBigWinPayload = {
  id: number;
  amountMmk: string;
  thresholdMmk: string;
  gameId: number | null;
  gameName: string | null;
};

export type PlayerRealtimeEvent = {
  type: 'payment_status' | 'big_win';
  action: 'approved' | 'rejected' | 'big_win' | string;
  at: string;
  audiencePlayerId: number;
  payload: PlayerPaymentStatusPayload | PlayerBigWinPayload;
};

type SseTicket = {
  hash: string;
  playerId: number;
  expiresAt: number;
};

@Injectable()
export class PlayerEventsService {
  private readonly subject = new Subject<PlayerRealtimeEvent>();
  private readonly tickets = new Map<string, SseTicket>();

  issueSseTicket(
    playerId: number,
    ttlSec = 60,
  ): { ticket: string; expiresAt: string } {
    this.pruneTickets();
    const ticket = createOpaqueToken(32);
    const expiresAtMs = Date.now() + ttlSec * 1000;
    this.tickets.set(hashToken(ticket), {
      hash: hashToken(ticket),
      playerId,
      expiresAt: expiresAtMs,
    });
    return { ticket, expiresAt: new Date(expiresAtMs).toISOString() };
  }

  consumeSseTicket(ticket: string): { playerId: number } | null {
    this.pruneTickets();
    const key = hashToken(ticket);
    const row = this.tickets.get(key);
    if (!row) return null;
    if (row.expiresAt < Date.now()) {
      this.tickets.delete(key);
      return null;
    }
    return { playerId: row.playerId };
  }

  private pruneTickets() {
    const now = Date.now();
    for (const [k, v] of this.tickets) {
      if (v.expiresAt < now) this.tickets.delete(k);
    }
  }

  /** One-shot approve/reject push to the owning player. */
  emitPaymentStatus(
    playerId: number,
    action: 'approved' | 'rejected',
    payload: PlayerPaymentStatusPayload,
  ) {
    if (!playerId) return;
    this.subject.next({
      type: 'payment_status',
      action,
      at: new Date().toISOString(),
      audiencePlayerId: playerId,
      payload,
    });
  }

  /** Own big-win toast for the player (in-game overlay). */
  emitBigWin(playerId: number, payload: PlayerBigWinPayload) {
    if (!playerId) return;
    this.subject.next({
      type: 'big_win',
      action: 'big_win',
      at: new Date().toISOString(),
      audiencePlayerId: playerId,
      payload,
    });
  }

  streamForPlayer(playerId: number): Observable<MessageEvent> {
    return this.subject.asObservable().pipe(
      filter((ev) => ev.audiencePlayerId === playerId),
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
