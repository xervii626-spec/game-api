-- CreateTable
CREATE TABLE "agent_payment_methods" (
    "id" SERIAL NOT NULL,
    "agent_id" INTEGER NOT NULL,
    "type" VARCHAR(20) NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "phone" VARCHAR(30),
    "account_name" VARCHAR(100),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_payment_methods_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "payment_requests" ADD COLUMN "agent_id" INTEGER,
ADD COLUMN "method_id" INTEGER,
ADD COLUMN "method_phone" VARCHAR(30);

-- Alter method column width for longer names
ALTER TABLE "payment_requests" ALTER COLUMN "method" TYPE VARCHAR(80);

-- CreateIndex
CREATE INDEX "agent_payment_methods_agent_id_type_is_active_idx" ON "agent_payment_methods"("agent_id", "type", "is_active");

-- CreateIndex
CREATE INDEX "payment_requests_agent_id_status_created_at_idx" ON "payment_requests"("agent_id", "status", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "agent_payment_methods" ADD CONSTRAINT "agent_payment_methods_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "admin_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_requests" ADD CONSTRAINT "payment_requests_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "admin_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_requests" ADD CONSTRAINT "payment_requests_method_id_fkey" FOREIGN KEY ("method_id") REFERENCES "agent_payment_methods"("id") ON DELETE SET NULL ON UPDATE CASCADE;
