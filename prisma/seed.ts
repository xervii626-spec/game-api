/**
 * Full test seed — admin + master/sub agents + players + methods + payments.
 *
 * Default credentials:
 * - Player portal (all players): password = Test1234
 * - Admin portal: admin / admin123456
 * - Agent portal (all agents): password = Agent1234
 *
 * Run: npm run prisma:seed
 */
import { PrismaClient, Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';

const prisma = new PrismaClient();
const PLAYER_PASSWORD = 'Test1234';
const AGENT_PASSWORD = 'Agent1234';

type SeedPlayer = {
  username: string;
  nickname: string;
  currency: string;
  country: string;
  gender: boolean | null;
  isBlocked: boolean;
  realBalance: string;
  bonusMoney?: string;
  bonusWin?: string;
  frozenMoney?: string;
};

const PLAYERS: SeedPlayer[] = [
  { username: 'player01', nickname: 'Lucky One', currency: 'USD', country: 'MM', gender: true, isBlocked: false, realBalance: '100.0000', bonusMoney: '5.0000' },
  { username: 'player02', nickname: 'Gold Ace', currency: 'USD', country: 'MM', gender: false, isBlocked: false, realBalance: '250.5000' },
  { username: 'player03', nickname: 'Slot King', currency: 'USD', country: 'TH', gender: true, isBlocked: false, realBalance: '50.0000', bonusWin: '10.2500' },
  { username: 'demo_user', nickname: 'Demo Player', currency: 'USD', country: 'MM', gender: null, isBlocked: false, realBalance: '1000.0000' },
  { username: 'broke_user', nickname: 'Empty Pocket', currency: 'USD', country: 'MM', gender: true, isBlocked: false, realBalance: '0.0000' },
  { username: 'blocked_user', nickname: 'Blocked Guy', currency: 'USD', country: 'MM', gender: false, isBlocked: true, realBalance: '75.0000' },
];

async function ensureAdmin() {
  const username = process.env.ADMIN_USERNAME ?? 'admin';
  const password = process.env.ADMIN_PASSWORD ?? 'admin123456';
  const displayName = process.env.ADMIN_DISPLAY_NAME ?? 'Super Admin';
  let admin = await prisma.adminUser.findUnique({ where: { username } });
  if (!admin) {
    admin = await prisma.adminUser.create({
      data: { username, displayName, role: 'admin', passwordHash: await bcrypt.hash(password, 10) },
    });
  }
  return admin;
}

async function ensureAgent(
  username: string,
  displayName: string,
  role: 'master_agent' | 'sub_agent',
  parentId: number | null,
  phone?: string,
) {
  const existing = await prisma.adminUser.findUnique({ where: { username } });
  const passwordHash = await bcrypt.hash(AGENT_PASSWORD, 10);
  if (!existing) {
    return prisma.adminUser.create({
      data: { username, displayName, role, parentId, phone: phone ?? null, isActive: true, passwordHash },
    });
  }
  return prisma.adminUser.update({
    where: { id: existing.id },
    data: { displayName, role, parentId, phone: phone ?? existing.phone, isActive: true, passwordHash },
  });
}

async function ensureAgents() {
  const master = await ensureAgent('master01', 'Master Agent 01', 'master_agent', null, '+959777100001');
  const sub = await ensureAgent('sub01', 'Sub Agent 01', 'sub_agent', master.id, '+959777200001');
  return { master, sub };
}

async function ensureFxRate() {
  await prisma.platformSetting.upsert({
    where: { key: 'mmk_per_usd' },
    create: { key: 'mmk_per_usd', value: process.env.MMK_PER_USD ?? '4500' },
    update: {},
  });
}

async function seedPlayers(adminId: number) {
  const passwordHash = await bcrypt.hash(PLAYER_PASSWORD, 10);
  for (const p of PLAYERS) {
    const existing = await prisma.player.findUnique({ where: { username: p.username } });
    if (existing) {
      await prisma.wallet.upsert({
        where: { playerId: existing.id },
        create: {
          playerId: existing.id,
          realBalance: new Prisma.Decimal(p.realBalance),
          bonusMoney: new Prisma.Decimal(p.bonusMoney ?? '0'),
          bonusWin: new Prisma.Decimal(p.bonusWin ?? '0'),
          frozenMoney: new Prisma.Decimal(p.frozenMoney ?? '0'),
        },
        update: {
          realBalance: new Prisma.Decimal(p.realBalance),
          bonusMoney: new Prisma.Decimal(p.bonusMoney ?? '0'),
          bonusWin: new Prisma.Decimal(p.bonusWin ?? '0'),
          frozenMoney: new Prisma.Decimal(p.frozenMoney ?? '0'),
        },
      });
      await prisma.player.update({
        where: { id: existing.id },
        data: { nickname: p.nickname, passwordHash, currency: p.currency, country: p.country, gender: p.gender, isBlocked: p.isBlocked },
      });
      continue;
    }
    const player = await prisma.player.create({
      data: {
        username: p.username,
        nickname: p.nickname,
        passwordHash,
        currency: p.currency,
        country: p.country,
        gender: p.gender,
        isBlocked: p.isBlocked,
        wallet: {
          create: {
            realBalance: new Prisma.Decimal(p.realBalance),
            bonusMoney: new Prisma.Decimal(p.bonusMoney ?? '0'),
            bonusWin: new Prisma.Decimal(p.bonusWin ?? '0'),
            frozenMoney: new Prisma.Decimal(p.frozenMoney ?? '0'),
          },
        },
      },
    });
    if (Number(p.realBalance) > 0) {
      await prisma.walletLedger.create({
        data: {
          playerId: player.id,
          adminId,
          type: 'admin_credit',
          amount: new Prisma.Decimal(p.realBalance),
          balanceAfter: new Prisma.Decimal(p.realBalance),
          currency: p.currency,
          note: 'seed opening balance',
        },
      });
    }
  }
}

async function mapPlayersToAgents(masterId: number, subId: number) {
  const mappings = [
    { username: 'player01', agentId: masterId },
    { username: 'demo_user', agentId: masterId },
    { username: 'player02', agentId: subId },
    { username: 'player03', agentId: subId },
    { username: 'broke_user', agentId: subId },
  ];
  for (const m of mappings) {
    const player = await prisma.player.findUnique({ where: { username: m.username } });
    if (player && player.agentId !== m.agentId) {
      await prisma.player.update({ where: { id: player.id }, data: { agentId: m.agentId } });
    }
  }
}

async function upsertMethod(input: { agentId: number; type: 'deposit' | 'withdraw'; name: string; phone?: string | null; accountName?: string | null; sortOrder?: number }) {
  const existing = await prisma.agentPaymentMethod.findFirst({
    where: { agentId: input.agentId, type: input.type, name: input.name },
  });
  if (!existing) {
    return prisma.agentPaymentMethod.create({
      data: {
        agentId: input.agentId,
        type: input.type,
        name: input.name,
        phone: input.phone ?? null,
        accountName: input.accountName ?? null,
        isActive: true,
        sortOrder: input.sortOrder ?? 0,
      },
    });
  }
  return prisma.agentPaymentMethod.update({
    where: { id: existing.id },
    data: { phone: input.phone ?? existing.phone, accountName: input.accountName ?? existing.accountName, isActive: true, sortOrder: input.sortOrder ?? existing.sortOrder },
  });
}

async function seedAgentMethods(masterId: number, subId: number) {
  await upsertMethod({ agentId: masterId, type: 'deposit', name: 'KBZPay Master', phone: '09777100001', accountName: 'Master One', sortOrder: 1 });
  await upsertMethod({ agentId: masterId, type: 'withdraw', name: 'WavePay Master', phone: null, accountName: 'Master One', sortOrder: 2 });
  await upsertMethod({ agentId: subId, type: 'deposit', name: 'KBZPay Sub', phone: '09777200001', accountName: 'Sub One', sortOrder: 1 });
  await upsertMethod({ agentId: subId, type: 'withdraw', name: 'AYA Pay Sub', phone: null, accountName: 'Sub One', sortOrder: 2 });
}

async function ensurePaymentRequest(reference: string, data: Prisma.PaymentRequestCreateInput) {
  const existing = await prisma.paymentRequest.findFirst({ where: { reference } });
  if (existing) return existing;
  return prisma.paymentRequest.create({ data });
}

async function seedPlayerPaymentRequests(adminId: number) {
  const player01 = await prisma.player.findUnique({ where: { username: 'player01' } });
  const player02 = await prisma.player.findUnique({ where: { username: 'player02' } });
  const player03 = await prisma.player.findUnique({ where: { username: 'player03' } });
  if (!player01 || !player02 || !player03 || !player01.agentId || !player02.agentId || !player03.agentId) return;

  const m01 = await prisma.agentPaymentMethod.findFirst({ where: { agentId: player01.agentId, type: 'deposit', isActive: true } });
  const m02 = await prisma.agentPaymentMethod.findFirst({ where: { agentId: player02.agentId, type: 'withdraw', isActive: true } });
  const m03 = await prisma.agentPaymentMethod.findFirst({ where: { agentId: player03.agentId, type: 'deposit', isActive: true } });
  if (!m01 || !m02 || !m03) return;

  await ensurePaymentRequest('SEED-PLAYER-PENDING-001', {
    player: { connect: { id: player01.id } },
    agent: { connect: { id: player01.agentId } },
    paymentMethod: { connect: { id: m01.id } },
    type: 'deposit',
    status: 'pending',
    amountMmk: new Prisma.Decimal('30000'),
    amountUsd: new Prisma.Decimal('6.6667'),
    rateUsed: new Prisma.Decimal('4500'),
    method: m01.name,
    methodPhone: m01.phone,
    reference: 'SEED-PLAYER-PENDING-001',
    playerNote: 'seed pending deposit',
  });

  await ensurePaymentRequest('SEED-PLAYER-WITHDRAW-001', {
    player: { connect: { id: player02.id } },
    agent: { connect: { id: player02.agentId } },
    paymentMethod: { connect: { id: m02.id } },
    type: 'withdraw',
    status: 'pending',
    amountMmk: new Prisma.Decimal('22500'),
    amountUsd: new Prisma.Decimal('5.0000'),
    rateUsed: new Prisma.Decimal('4500'),
    method: m02.name,
    methodPhone: m02.phone,
    reference: 'SEED-PLAYER-WITHDRAW-001',
    playerNote: 'seed pending withdraw',
  });

  await ensurePaymentRequest('SEED-PLAYER-APPROVED-001', {
    player: { connect: { id: player03.id } },
    agent: { connect: { id: player03.agentId } },
    paymentMethod: { connect: { id: m03.id } },
    type: 'deposit',
    status: 'approved',
    amountMmk: new Prisma.Decimal('45000'),
    amountUsd: new Prisma.Decimal('10.0000'),
    rateUsed: new Prisma.Decimal('4500'),
    method: m03.name,
    methodPhone: m03.phone,
    reference: 'SEED-PLAYER-APPROVED-001',
    playerNote: 'seed approved deposit',
    admin: { connect: { id: adminId } },
    adminNote: 'seed approved',
    reviewedAt: new Date(),
  });
}

async function ensureAgentPaymentRequest(reference: string, data: Prisma.AgentPaymentRequestCreateInput) {
  const existing = await prisma.agentPaymentRequest.findFirst({ where: { reference } });
  if (existing) return existing;
  return prisma.agentPaymentRequest.create({ data });
}

async function seedAgentPaymentRequests(masterId: number, subId: number) {
  const player02 = await prisma.player.findUnique({ where: { username: 'player02' } });
  const player03 = await prisma.player.findUnique({ where: { username: 'player03' } });
  if (!player02 || !player03) return;

  await ensureAgentPaymentRequest('SEED-AGENT-PENDING-001', {
    requester: { connect: { id: subId } },
    master: { connect: { id: masterId } },
    player: { connect: { id: player02.id } },
    type: 'deposit',
    status: 'pending',
    amountMmk: new Prisma.Decimal('60000'),
    amountUsd: new Prisma.Decimal('13.3333'),
    rateUsed: new Prisma.Decimal('4500'),
    method: 'KBZ',
    reference: 'SEED-AGENT-PENDING-001',
    requesterNote: 'sub requested deposit for player02',
  });

  await ensureAgentPaymentRequest('SEED-AGENT-APPROVED-001', {
    requester: { connect: { id: subId } },
    master: { connect: { id: masterId } },
    player: { connect: { id: player03.id } },
    type: 'withdraw',
    status: 'approved',
    amountMmk: new Prisma.Decimal('13500'),
    amountUsd: new Prisma.Decimal('3.0000'),
    rateUsed: new Prisma.Decimal('4500'),
    method: 'Wave',
    reference: 'SEED-AGENT-APPROVED-001',
    requesterNote: 'sub requested withdraw for player03',
    reviewer: { connect: { id: masterId } },
    reviewerNote: 'seed approved by master',
    reviewedAt: new Date(),
  });
}

async function seedSampleRgsTx() {
  const player02 = await prisma.player.findUnique({ where: { username: 'player02' } });
  if (!player02) return;
  const exists = await prisma.transaction.findFirst({ where: { rgsTransactionId: BigInt(900000001) } });
  if (exists) return;
  await prisma.transaction.createMany({
    data: [
      { playerId: player02.id, rgsTransactionId: BigInt(900000001), typeId: 1, direction: 'withdraw', amount: new Prisma.Decimal('5.0000'), currency: 'USD', gameId: 101, status: 'completed' },
      { playerId: player02.id, rgsTransactionId: BigInt(900000002), rgsRelatedTransactionId: BigInt(900000001), typeId: 2, direction: 'deposit', amount: new Prisma.Decimal('12.5000'), currency: 'USD', gameId: 101, status: 'completed' },
    ],
  });
}

async function main() {
  const admin = await ensureAdmin();
  const { master, sub } = await ensureAgents();
  await ensureFxRate();
  await seedPlayers(admin.id);
  await mapPlayersToAgents(master.id, sub.id);
  await seedAgentMethods(master.id, sub.id);
  await seedPlayerPaymentRequests(admin.id);
  await seedAgentPaymentRequests(master.id, sub.id);
  await seedSampleRgsTx();

  console.log('Admin portal:', `${admin.username} / ${process.env.ADMIN_PASSWORD ?? 'admin123456'}`);
  console.log('Agent portal: master01 /', AGENT_PASSWORD);
  console.log('Agent portal: sub01 /', AGENT_PASSWORD);
  console.log('Player portal (all):', PLAYER_PASSWORD);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
