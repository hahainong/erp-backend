-- AlterTable
ALTER TABLE "items" ADD COLUMN     "barcode" TEXT,
ADD COLUMN     "cost_price" DECIMAL(15,4),
ADD COLUMN     "description" TEXT,
ADD COLUMN     "direct_sale" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "max_stock" DECIMAL(15,4),
ADD COLUMN     "min_stock" DECIMAL(15,4),
ADD COLUMN     "order_note" TEXT,
ADD COLUMN     "sku" TEXT,
ADD COLUMN     "weight" DECIMAL(10,2);
