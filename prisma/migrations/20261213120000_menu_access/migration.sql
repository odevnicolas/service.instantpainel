-- CreateTable
CREATE TABLE "MenuAccess" (
    "menuId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,

    CONSTRAINT "MenuAccess_pkey" PRIMARY KEY ("menuId","userId")
);

-- CreateIndex
CREATE INDEX "MenuAccess_userId_idx" ON "MenuAccess"("userId");

-- AddForeignKey
ALTER TABLE "MenuAccess" ADD CONSTRAINT "MenuAccess_menuId_fkey" FOREIGN KEY ("menuId") REFERENCES "Menu"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MenuAccess" ADD CONSTRAINT "MenuAccess_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

