ALTER TABLE "OrganizationSettings"
  ADD COLUMN "outreachPaused" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "sendHourStart" INTEGER NOT NULL DEFAULT 9,
  ADD COLUMN "sendHourEnd" INTEGER NOT NULL DEFAULT 18,
  ADD COLUMN "sendWeekends" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "followUpDays" INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN "outreachTemplate" VARCHAR(1200);

CREATE TYPE "OutreachStatus" AS ENUM ('PENDING', 'QUEUED', 'SENT', 'FAILED', 'SKIPPED', 'CANCELLED');

CREATE TABLE "OutreachItem" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "leadId" UUID NOT NULL,
  "createdById" UUID,
  "teamRunId" UUID,
  "kind" VARCHAR(20) NOT NULL,
  "body" VARCHAR(1500),
  "status" "OutreachStatus" NOT NULL DEFAULT 'PENDING',
  "reason" VARCHAR(500),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "messageId" UUID,
  "notBefore" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OutreachItem_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "OutreachItem_leadId_kind_key" ON "OutreachItem"("leadId", "kind");
CREATE INDEX "OutreachItem_organizationId_status_notBefore_idx" ON "OutreachItem"("organizationId", "status", "notBefore");
ALTER TABLE "OutreachItem" ADD CONSTRAINT "OutreachItem_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OutreachItem" ADD CONSTRAINT "OutreachItem_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;
