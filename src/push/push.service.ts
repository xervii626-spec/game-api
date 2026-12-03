import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RegisterPushTokenDto } from './dto/register-push-token.dto';

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
// (watch trigger) Prisma client regenerated for push/notification models
const CHUNK_SIZE = 100;

export type PushMessage = {
  title: string;
  body: string;
  data?: Record<string, unknown>;
};

type ExpoTicket = {
  status: 'ok' | 'error';
  id?: string;
  message?: string;
  details?: { error?: string };
};

/**
 * Device push via the Expo Push Service (FCM/APNs behind it).
 * Used ONLY for announcement broadcasts — payments stay in-app.
 */
@Injectable()
export class PushService {
  private readonly log = new Logger(PushService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** One token = one device install; it can move between players (shared phone). */
  async registerToken(playerId: number, dto: RegisterPushTokenDto) {
    await this.prisma.playerPushToken.upsert({
      where: { token: dto.token },
      create: {
        playerId,
        token: dto.token,
        platform: dto.platform,
        deviceId: dto.deviceId ?? null,
        isActive: true,
        lastSeenAt: new Date(),
      },
      update: {
        playerId,
        platform: dto.platform,
        deviceId: dto.deviceId ?? null,
        isActive: true,
        lastSeenAt: new Date(),
      },
    });
    return { ok: true };
  }

  async deactivateToken(playerId: number, token: string) {
    await this.prisma.playerPushToken.updateMany({
      where: { playerId, token },
      data: { isActive: false },
    });
    return { ok: true };
  }

  /**
   * Send one push to every active device of the given players.
   * Never throws — push is best-effort and must not break the caller.
   */
  async sendToPlayers(
    playerIds: number[],
    message: PushMessage,
  ): Promise<{ targeted: number; sent: number }> {
    if (playerIds.length === 0) return { targeted: 0, sent: 0 };
    try {
      const rows = await this.prisma.playerPushToken.findMany({
        where: { playerId: { in: playerIds }, isActive: true },
        select: { id: true, token: true },
      });
      const tokens = rows.filter(
        (r) =>
          r.token.startsWith('ExponentPushToken[') ||
          r.token.startsWith('ExpoPushToken['),
      );
      if (tokens.length === 0) return { targeted: 0, sent: 0 };

      let sent = 0;
      for (let i = 0; i < tokens.length; i += CHUNK_SIZE) {
        const chunk = tokens.slice(i, i + CHUNK_SIZE);
        const payload = chunk.map((t) => ({
          to: t.token,
          sound: 'default',
          title: message.title,
          body: message.body,
          data: message.data ?? {},
          priority: 'high',
          channelId: 'announcements',
        }));

        const res = await fetch(EXPO_PUSH_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'Accept-Encoding': 'gzip',
          },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          this.log.warn(`Expo push HTTP ${res.status}`);
          continue;
        }
        const json = (await res.json()) as { data?: ExpoTicket[] };
        const tickets = json.data ?? [];

        const deadIds: number[] = [];
        tickets.forEach((ticket, idx) => {
          if (ticket.status === 'ok') {
            sent += 1;
          } else if (ticket.details?.error === 'DeviceNotRegistered') {
            const row = chunk[idx];
            if (row) deadIds.push(row.id);
          }
        });
        if (deadIds.length > 0) {
          await this.prisma.playerPushToken.updateMany({
            where: { id: { in: deadIds } },
            data: { isActive: false },
          });
        }
      }
      return { targeted: tokens.length, sent };
    } catch (e) {
      this.log.warn(
        `Expo push failed: ${e instanceof Error ? e.message : String(e)}`,
      );
      return { targeted: 0, sent: 0 };
    }
  }
}
