CREATE TABLE "promissory_installment_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"promissory_note_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"payment_id" uuid NOT NULL,
	"amount_cents" bigint NOT NULL,
	"paid_at" timestamp with time zone NOT NULL,
	CONSTRAINT "promissory_installment_payments_payment_id_unique" UNIQUE("payment_id"),
	CONSTRAINT "promissory_installment_payments_sequence" CHECK ("promissory_installment_payments"."sequence" >= 1),
	CONSTRAINT "promissory_installment_payments_amount_positive" CHECK ("promissory_installment_payments"."amount_cents" > 0)
);
--> statement-breakpoint
ALTER TABLE "promissory_installment_payments" ADD CONSTRAINT "promissory_installment_payments_promissory_note_id_promissory_notes_id_fk" FOREIGN KEY ("promissory_note_id") REFERENCES "public"."promissory_notes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promissory_installment_payments" ADD CONSTRAINT "promissory_installment_payments_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "promissory_installment_payments_note_seq_uq" ON "promissory_installment_payments" USING btree ("promissory_note_id","sequence");--> statement-breakpoint
-- Installment payments are part of the money trail: immutable once written, like payments and receipts.
CREATE TRIGGER promissory_installment_payments_immutable
  BEFORE UPDATE OR DELETE ON promissory_installment_payments
  FOR EACH ROW EXECUTE FUNCTION medcore_reject_change();
