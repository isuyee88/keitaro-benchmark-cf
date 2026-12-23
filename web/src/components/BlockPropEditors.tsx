import { lazy, Suspense, useContext } from "react";
import { Button, Group, Select, Stack, Text, Textarea, TextInput } from "@mantine/core";
import type { ModularBlock } from "../../../shared/landing-modular";
import { FaqAccordionEditor, MethodologyAuthorEditor } from "./BlockAffiliateEditors";
import { ComparisonTableEditor, SocialProofEditor, TopListEditor, VersusBoxEditor } from "./BlockListEditors";
import { DialogDepth, popupZIndex } from "../lib/dialog-layer";

const LazyRichMediaEditor = lazy(() => import("./RichMediaEditor"));

const COMPLIANCE_PRESETS: Record<string, string> = {
  us_ftc:
    "Affiliate Disclosure: This page contains affiliate links. If you purchase through these links, we may earn a commission at no extra cost to you.",
  eu_gdpr:
    "Notice: Independent comparison service. We may receive compensation from partners featured on this site. Personal data is processed per GDPR.",
  de_impressum:
    "Werbung / Anzeige: Diese Seite enthält Affiliate-Links. Bei einem Kauf über diese Links erhalten wir ggf. eine Provision.",
  finance_risk:
    "Risk Warning: Trading and financial products carry significant risk. Information on this page is for educational purposes only and not financial advice.",
};

function strProp(props: Record<string, unknown>, key: string, fallback = ""): string {
  return typeof props[key] === "string" ? (props[key] as string) : fallback;
}

function arrProp<T>(props: Record<string, unknown>, key: string): T[] {
  return Array.isArray(props[key]) ? (props[key] as T[]) : [];
}

function splitLines(val: string): string[] {
  return val
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

function TrustHeaderEditor({
  props,
  onChange,
}: {
  props: Record<string, unknown>;
  onChange: (p: Record<string, unknown>) => void;
}) {
  return (
    <Stack gap="xs">
      <div className="grid gap-2 sm:grid-cols-2">
        <TextInput
          size="sm"
          label="Brand / Site Name"
          value={strProp(props, "brandName")}
          onChange={(e) => onChange({ ...props, brandName: e.currentTarget.value })}
        />
        <TextInput
          size="sm"
          label="Updated Tag"
          value={strProp(props, "updatedText")}
          onChange={(e) => onChange({ ...props, updatedText: e.currentTarget.value })}
        />
      </div>
      <TextInput
        size="sm"
        label="Top Disclosure Bar"
        value={strProp(props, "disclosureText")}
        onChange={(e) => onChange({ ...props, disclosureText: e.currentTarget.value })}
      />
    </Stack>
  );
}

function HeroBlockEditor({
  props,
  onChange,
  onPickImage,
}: {
  props: Record<string, unknown>;
  onChange: (p: Record<string, unknown>) => void;
  onPickImage: (applyUrl: (url: string) => void) => void;
}) {
  return (
    <Stack gap="xs">
      <div className="grid gap-2 sm:grid-cols-2">
        <TextInput
          size="sm"
          label="Title"
          value={strProp(props, "title")}
          onChange={(e) => onChange({ ...props, title: e.currentTarget.value })}
        />
        <TextInput
          size="sm"
          label="Badge"
          value={strProp(props, "badge")}
          onChange={(e) => onChange({ ...props, badge: e.currentTarget.value })}
        />
      </div>
      <TextInput
        size="sm"
        label="Subtitle"
        value={strProp(props, "subtitle")}
        onChange={(e) => onChange({ ...props, subtitle: e.currentTarget.value })}
      />
      <Group align="flex-end" gap="xs">
        <TextInput
          size="sm"
          className="flex-1"
          label="Hero Image URL"
          value={strProp(props, "image")}
          onChange={(e) => onChange({ ...props, image: e.currentTarget.value })}
        />
        <Button
          type="button"
          size="sm"
          variant="light"
          onClick={() => onPickImage((url) => onChange({ ...props, image: url }))}
        >
          Pick R2 Image
        </Button>
      </Group>
      <div className="grid gap-2 sm:grid-cols-2">
        <TextInput
          size="sm"
          label="CTA Text"
          value={strProp(props, "ctaText")}
          onChange={(e) => onChange({ ...props, ctaText: e.currentTarget.value })}
        />
        <TextInput
          size="sm"
          label="CTA URL ({target})"
          value={strProp(props, "ctaUrl", "{target}")}
          onChange={(e) => onChange({ ...props, ctaUrl: e.currentTarget.value })}
        />
      </div>
    </Stack>
  );
}

function OfferBoxPriceFields({
  props,
  onChange,
}: {
  props: Record<string, unknown>;
  onChange: (p: Record<string, unknown>) => void;
}) {
  return (
    <>
      <div className="grid gap-2 sm:grid-cols-3">
        <TextInput
          size="sm"
          label="Offer Title"
          value={strProp(props, "title")}
          onChange={(e) => onChange({ ...props, title: e.currentTarget.value })}
        />
        <TextInput
          size="sm"
          label="Discount Tag (Corner)"
          value={strProp(props, "discountTag")}
          onChange={(e) => onChange({ ...props, discountTag: e.currentTarget.value })}
        />
        <TextInput
          size="sm"
          label="Score / Rating"
          value={strProp(props, "rating")}
          onChange={(e) => onChange({ ...props, rating: e.currentTarget.value })}
        />
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        <TextInput
          size="sm"
          label="Old Price"
          value={strProp(props, "oldPrice")}
          onChange={(e) => onChange({ ...props, oldPrice: e.currentTarget.value })}
        />
        <TextInput
          size="sm"
          label="Deal Price"
          value={strProp(props, "price")}
          onChange={(e) => onChange({ ...props, price: e.currentTarget.value })}
        />
        <TextInput
          size="sm"
          label="Coupon Code"
          value={strProp(props, "couponCode")}
          onChange={(e) => onChange({ ...props, couponCode: e.currentTarget.value })}
        />
      </div>
    </>
  );
}

function OfferBoxEditor({
  props,
  onChange,
}: {
  props: Record<string, unknown>;
  onChange: (p: Record<string, unknown>) => void;
}) {
  return (
    <Stack gap="xs">
      <OfferBoxPriceFields props={props} onChange={onChange} />
      <Textarea
        size="sm"
        minRows={2}
        autosize
        label="Summary"
        value={strProp(props, "summary")}
        onChange={(e) => onChange({ ...props, summary: e.currentTarget.value })}
      />
      <div className="grid gap-2 sm:grid-cols-2">
        <Textarea
          size="sm"
          minRows={2}
          autosize
          label="Pros (one per line)"
          value={arrProp<string>(props, "pros").join("\n")}
          onChange={(e) => onChange({ ...props, pros: splitLines(e.currentTarget.value) })}
        />
        <Textarea
          size="sm"
          minRows={2}
          autosize
          label="Cons (one per line)"
          value={arrProp<string>(props, "cons").join("\n")}
          onChange={(e) => onChange({ ...props, cons: splitLines(e.currentTarget.value) })}
        />
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <TextInput
          size="sm"
          label="CTA Text"
          value={strProp(props, "ctaText", "Claim Offer")}
          onChange={(e) => onChange({ ...props, ctaText: e.currentTarget.value })}
        />
        <TextInput
          size="sm"
          label="CTA URL ({target})"
          value={strProp(props, "ctaUrl", "{target}")}
          onChange={(e) => onChange({ ...props, ctaUrl: e.currentTarget.value })}
        />
      </div>
    </Stack>
  );
}

function QuizBlockEditor({
  props,
  onChange,
}: {
  props: Record<string, unknown>;
  onChange: (p: Record<string, unknown>) => void;
}) {
  return (
    <Stack gap="xs">
      <TextInput
        size="sm"
        label="Quiz Heading"
        value={strProp(props, "heading")}
        onChange={(e) => onChange({ ...props, heading: e.currentTarget.value })}
      />
      <TextInput
        size="sm"
        label="Question"
        value={strProp(props, "question")}
        onChange={(e) => onChange({ ...props, question: e.currentTarget.value })}
      />
      <Textarea
        size="sm"
        minRows={3}
        autosize
        label="Options (one per line)"
        value={arrProp<string>(props, "options").join("\n")}
        onChange={(e) => onChange({ ...props, options: splitLines(e.currentTarget.value) })}
      />
      <div className="grid gap-2 sm:grid-cols-2">
        <TextInput
          size="sm"
          label="Result Title"
          value={strProp(props, "resultTitle")}
          onChange={(e) => onChange({ ...props, resultTitle: e.currentTarget.value })}
        />
        <TextInput
          size="sm"
          label="Result CTA URL"
          value={strProp(props, "ctaUrl", "{target}")}
          onChange={(e) => onChange({ ...props, ctaUrl: e.currentTarget.value })}
        />
      </div>
    </Stack>
  );
}

function ComplianceFooterEditor({
  props,
  onChange,
}: {
  props: Record<string, unknown>;
  onChange: (p: Record<string, unknown>) => void;
}) {
  return (
    <Stack gap="xs">
      <Select
        size="sm"
        label="Compliance Region Preset"
        comboboxProps={{ zIndex: popupZIndex(useContext(DialogDepth)) }}
        value={strProp(props, "presetRegion", "us_ftc")}
        data={[
          { value: "us_ftc", label: "US · FTC Affiliate Disclosure" },
          { value: "eu_gdpr", label: "EU · GDPR & Partner Disclosure" },
          { value: "de_impressum", label: "DE · Anzeige / Affiliate Hinweis" },
          { value: "finance_risk", label: "Finance / Crypto · Risk Warning" },
        ]}
        onChange={(val) => {
          if (!val) return;
          onChange({
            ...props,
            presetRegion: val,
            disclaimer: COMPLIANCE_PRESETS[val] ?? strProp(props, "disclaimer"),
          });
        }}
      />
      <Textarea
        size="sm"
        minRows={2}
        autosize
        label="Disclaimer"
        value={strProp(props, "disclaimer")}
        onChange={(e) => onChange({ ...props, disclaimer: e.currentTarget.value })}
      />
      <TextInput
        size="sm"
        label="Copyright"
        value={strProp(props, "copyright")}
        onChange={(e) => onChange({ ...props, copyright: e.currentTarget.value })}
      />
    </Stack>
  );
}

export default function BlockPropEditor({
  block,
  onChange,
  onPickImage,
}: {
  block: ModularBlock;
  onChange: (nextProps: Record<string, unknown>) => void;
  onPickImage: (applyUrl: (url: string) => void) => void;
}) {
  switch (block.type) {
    case "trust_header":
      return <TrustHeaderEditor props={block.props} onChange={onChange} />;
    case "hero":
      return <HeroBlockEditor props={block.props} onChange={onChange} onPickImage={onPickImage} />;
    case "methodology_author":
      return <MethodologyAuthorEditor props={block.props} onChange={onChange} />;
    case "offer_box":
      return <OfferBoxEditor props={block.props} onChange={onChange} />;
    case "top_list":
      return <TopListEditor props={block.props} onChange={onChange} />;
    case "comparison_table":
      return <ComparisonTableEditor props={block.props} onChange={onChange} />;
    case "versus_box":
      return <VersusBoxEditor props={block.props} onChange={onChange} />;
    case "rich_media":
      return (
        <Suspense
          fallback={
            <Text size="xs" c="dimmed">
              Loading rich editor...
            </Text>
          }
        >
          <LazyRichMediaEditor
            value={strProp(block.props, "html")}
            onChange={(html) => onChange({ ...block.props, html })}
          />
        </Suspense>
      );
    case "quiz":
      return <QuizBlockEditor props={block.props} onChange={onChange} />;
    case "social_proof":
      return <SocialProofEditor props={block.props} onChange={onChange} />;
    case "faq_accordion":
      return <FaqAccordionEditor props={block.props} onChange={onChange} />;
    case "compliance_footer":
      return <ComplianceFooterEditor props={block.props} onChange={onChange} />;
  }
}
