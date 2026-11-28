CREATE TABLE "news_item_assets" (
	"news_item_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	CONSTRAINT "news_item_assets_news_item_id_asset_id_pk" PRIMARY KEY("news_item_id","asset_id")
);
--> statement-breakpoint
CREATE TABLE "news_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"url" text NOT NULL,
	"title" text NOT NULL,
	"title_key" text NOT NULL,
	"snippet" text DEFAULT '' NOT NULL,
	"source" text NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "news_items_snippet_length" CHECK (char_length("news_items"."snippet") <= 300)
);
--> statement-breakpoint
ALTER TABLE "news_item_assets" ADD CONSTRAINT "news_item_assets_news_item_id_news_items_id_fk" FOREIGN KEY ("news_item_id") REFERENCES "public"."news_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "news_item_assets" ADD CONSTRAINT "news_item_assets_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "news_item_assets_asset_id_idx" ON "news_item_assets" USING btree ("asset_id");--> statement-breakpoint
CREATE UNIQUE INDEX "news_items_url_key" ON "news_items" USING btree ("url");--> statement-breakpoint
CREATE UNIQUE INDEX "news_items_title_key_key" ON "news_items" USING btree ("title_key");--> statement-breakpoint
CREATE INDEX "news_items_published_at_idx" ON "news_items" USING btree ("published_at");