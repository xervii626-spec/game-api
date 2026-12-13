const { PrismaClient } = require("@prisma/client");
const p = new PrismaClient();

async function main() {
  await p.$executeRaw`DELETE FROM agent_daily_summaries`;

  await p.$executeRaw`
    INSERT INTO agent_daily_summaries (
      date_key, agent_id, total_bet_usd, bet_count, updated_at
    )
    SELECT
      to_char((t.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Yangon', 'YYYY-MM-DD'),
      p.agent_id,
      COALESCE(SUM(t.amount), 0),
      COUNT(*)::int,
      NOW()
    FROM transactions t
    INNER JOIN players p ON p.id = t.player_id
    WHERE t.direction = 'withdraw'
      AND t.status = 'completed'
      AND p.agent_id IS NOT NULL
    GROUP BY 1, 2
    ON CONFLICT (date_key, agent_id) DO UPDATE SET
      total_bet_usd = EXCLUDED.total_bet_usd,
      bet_count = EXCLUDED.bet_count,
      updated_at = NOW()
  `;

  await p.$executeRaw`
    INSERT INTO agent_daily_summaries (
      date_key, agent_id, total_win_usd, total_win_fee_usd, win_count, updated_at
    )
    SELECT
      to_char((t.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Yangon', 'YYYY-MM-DD'),
      p.agent_id,
      COALESCE(SUM(t.amount), 0),
      COALESCE(SUM(t.fee_usd), 0),
      COUNT(*)::int,
      NOW()
    FROM transactions t
    INNER JOIN players p ON p.id = t.player_id
    WHERE t.direction = 'deposit'
      AND t.status = 'completed'
      AND p.agent_id IS NOT NULL
    GROUP BY 1, 2
    ON CONFLICT (date_key, agent_id) DO UPDATE SET
      total_win_usd = EXCLUDED.total_win_usd,
      total_win_fee_usd = EXCLUDED.total_win_fee_usd,
      win_count = EXCLUDED.win_count,
      updated_at = NOW()
  `;

  await p.$executeRaw`
    INSERT INTO agent_daily_summaries (
      date_key, agent_id, total_deposit_usd, total_deposit_fee_usd, deposit_count, updated_at
    )
    SELECT
      to_char((COALESCE(pr.reviewed_at, pr.updated_at) AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Yangon', 'YYYY-MM-DD'),
      COALESCE(pr.agent_id, p.agent_id),
      COALESCE(SUM(pr.amount_usd), 0),
      COALESCE(SUM(pr.fee_usd), 0),
      COUNT(*)::int,
      NOW()
    FROM payment_requests pr
    INNER JOIN players p ON p.id = pr.player_id
    WHERE pr.type = 'deposit'
      AND pr.status = 'approved'
      AND COALESCE(pr.agent_id, p.agent_id) IS NOT NULL
    GROUP BY 1, 2
    ON CONFLICT (date_key, agent_id) DO UPDATE SET
      total_deposit_usd = EXCLUDED.total_deposit_usd,
      total_deposit_fee_usd = EXCLUDED.total_deposit_fee_usd,
      deposit_count = EXCLUDED.deposit_count,
      updated_at = NOW()
  `;

  await p.$executeRaw`
    INSERT INTO agent_daily_summaries (
      date_key, agent_id, total_withdraw_usd, total_withdraw_fee_usd, withdraw_count, updated_at
    )
    SELECT
      to_char((COALESCE(pr.reviewed_at, pr.updated_at) AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Yangon', 'YYYY-MM-DD'),
      COALESCE(pr.agent_id, p.agent_id),
      COALESCE(SUM(pr.amount_usd), 0),
      COALESCE(SUM(pr.fee_usd), 0),
      COUNT(*)::int,
      NOW()
    FROM payment_requests pr
    INNER JOIN players p ON p.id = pr.player_id
    WHERE pr.type = 'withdraw'
      AND pr.status = 'approved'
      AND COALESCE(pr.agent_id, p.agent_id) IS NOT NULL
    GROUP BY 1, 2
    ON CONFLICT (date_key, agent_id) DO UPDATE SET
      total_withdraw_usd = EXCLUDED.total_withdraw_usd,
      total_withdraw_fee_usd = EXCLUDED.total_withdraw_fee_usd,
      withdraw_count = EXCLUDED.withdraw_count,
      updated_at = NOW()
  `;

  const rows = await p.agentDailySummary.findMany({ orderBy: { dateKey: "asc" } });
  console.log(
    JSON.stringify(
      rows.map((r) => ({
        date: r.dateKey,
        agentId: r.agentId,
        bet: String(r.totalBetUsd),
        win: String(r.totalWinUsd),
        winFee: String(r.totalWinFeeUsd),
        dep: String(r.totalDepositUsd),
        depFee: String(r.totalDepositFeeUsd),
        betC: r.betCount,
        winC: r.winCount,
        depC: r.depositCount,
      })),
      null,
      2,
    ),
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => p.$disconnect());
