-- Payment method logo: preset logoKey replaced by uploaded image URL
ALTER TABLE "agent_payment_methods" ADD COLUMN "logo_url" VARCHAR(500);
ALTER TABLE "agent_payment_methods" DROP COLUMN "logo_key";
