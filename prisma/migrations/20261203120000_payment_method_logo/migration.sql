-- Payment method preset brand logo (kbzpay | wavepay | ayapay | cbpay | other)
ALTER TABLE "agent_payment_methods" ADD COLUMN "logo_key" VARCHAR(30);
