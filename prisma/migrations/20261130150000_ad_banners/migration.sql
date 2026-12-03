-- CreateTable
CREATE TABLE "ad_banners" (
    "id" SERIAL NOT NULL,
    "image_url" VARCHAR(500) NOT NULL,
    "image_key" VARCHAR(255),
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ad_banners_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ad_banners_is_active_sort_order_id_idx" ON "ad_banners"("is_active", "sort_order", "id");
