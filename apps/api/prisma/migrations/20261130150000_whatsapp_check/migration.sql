ALTER TABLE "Lead" ADD COLUMN "hasWhatsapp" BOOLEAN;
CREATE TABLE "WhatsAppCheck" (
  "organizationId" UUID NOT NULL,
  "phoneE164" VARCHAR(20) NOT NULL,
  "exists" BOOLEAN NOT NULL,
  "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WhatsAppCheck_pkey" PRIMARY KEY ("organizationId", "phoneE164")
);
ALTER TABLE "WhatsAppCheck" ADD CONSTRAINT "WhatsAppCheck_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
