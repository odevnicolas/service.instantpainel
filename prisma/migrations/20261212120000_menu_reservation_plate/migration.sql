-- AlterTable
ALTER TABLE "MenuReservation" ADD COLUMN     "previousLink" TEXT,
ADD COLUMN     "previousPageId" TEXT;

-- CreateIndex
CREATE INDEX "MenuReservation_table_idx" ON "MenuReservation"("table");
