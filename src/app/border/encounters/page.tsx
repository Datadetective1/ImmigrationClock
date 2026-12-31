import { buildMetadata } from "@/lib/seo";
import { ogImagePath } from "@/lib/share";
import { PageHeader } from "@/components/PageHeader";
import { Stat, StatRow } from "@/components/Stat";
import { ChartCard } from "@/components/ChartCard";
import { MethodologyNote } from "@/components/MethodologyNote";
import { BorderExplorer } from "@/components/BorderExplorer";
import { ChangeTracker } from "@/components/ChangeTracker";
import { borderChartMarkers } from "@/lib/events";
import { GroupedBarChart, HorizontalBarChart } from "@/components/charts/LazyCharts";
import { DataStatus } from "@/components/DataStatus";
import {
  borderYearlyData,
  borderDemographicsData,
  borderMonthlyData,
  borderCountryData,
} from "@/lib/chart-data";
import { cbpLatestChange, cbpLastComplete } from "@/lib/history";
import { cbpRows, UPDATED } from "@/lib/dataset";
import { LATEST_COMPLETE_FY, CURRENT_FY } from "@/lib/data";
import { formatNumber, fiscalYearLabel } from "@/lib/format";

export const metadata = buildMetadata({
  title: "Border Encounters",
  description:
    "CBP southwest, northern, and nationwide encounters by fiscal year and month, with family unit, single adult, and unaccompanied minor breakdowns.",
  path: "/border/encounters",
  image: ogImagePath("page", "border-encounters"),
  keywords: ["border encounters", "CBP", "southwest border", "family units"],
});

const SOURCE = {
  sourceName: "CBP Nationwide Encounters",
  sourceUrl: "https://www.cbp.gov/newsroom/stats/nationwide-encounters",
  sourceUpdatedAt: UPDATED.cbp_encounters,
};

export default function BorderEncountersPage() {
  const swNow = cbpRows.find((r) => r.fiscalYear === CURRENT_FY && r.border === "southwest")!;
  const national = cbpLatestChange();
  const closed = cbpLastComplete();
  const natPrev = cbpRows.find((r) => r.fiscalYear === LATEST_COMPLETE_FY && r.border === "nationwide")!;

  const yearly = {
    southwest: borderYearlyData("southwest"),
    northern: borderYearlyData("northern"),
    nationwide: borderYearlyData("nationwide"),
  };
  const demographics = {
    southwest: borderDemographicsData("southwest"),
    northern: borderDemographicsData("northern"),
    nationwide: borderDemographicsData("nationwide"),
  };
  const monthly = borderMonthlyData();
  const byCountry = borderCountryData();

  return (
    <div>
      <PageHeader
        eyebrow="Border Activity"
        title="Border encounters"
        description="Customs and Border Protection encounters across the southwest and northern borders and nationwide. Filter by sector below."
        crumbs={[
          { href: "/", label: "Home" },
          { href: "/border/encounters", label: "Border" },
        ]}
        share
      >
        <StatRow>
          <Stat
            label={national ? `Nationwide · FY${national.fiscalYear}${national.complete ? "" : " YTD"}` : "Nationwide"}
            value={national ? formatNumber(national.cumulative) : "—"}
            sub={national ? `Through ${national.latestPeriod}` : "Not available"}
          />
          <Stat label={`SW apprehensions · ${fiscalYearLabel(CURRENT_FY)}`} value={formatNumber(swNow.totalEncounters)} sub="Partial year" />
          {closed && closed.fy !== national?.fiscalYear ? (
            <Stat label={`Nationwide · FY${closed.fy}`} value={formatNumber(closed.cbpNationwideYtd)} sub="Full fiscal year" />
          ) : (
            <Stat label={`Nationwide · ${fiscalYearLabel(LATEST_COMPLETE_FY)}`} value={formatNumber(natPrev.totalEncounters)} sub="Full fiscal year" />
          )}
          <Stat label={`Family units · ${fiscalYearLabel(LATEST_COMPLETE_FY)}`} value={formatNumber(natPrev.familyUnits)} />
        </StatRow>
      </PageHeader>

      <div className="container-page space-y-8 py-10">
        <ChangeTracker />

        <BorderExplorer yearly={yearly} demographics={demographics} source={SOURCE} markers={borderChartMarkers()} />

        <ChartCard
          title="Monthly southwest encounters"
          subtitle={`${fiscalYearLabel(LATEST_COMPLETE_FY)} and partial ${fiscalYearLabel(CURRENT_FY)} · modeled monthly distribution`}
          source={SOURCE}
        >
          <GroupedBarChart
            data={monthly}
            xKey="label"
            series={[{ key: "Encounters", label: "Encounters", color: "#38bdf8" }]}
            height={300}
          dataCaption="CBP encounters by month and border"
          />
        </ChartCard>


        <ChartCard
          title="Encounters by citizenship"
          subtitle={`Nationwide · ${fiscalYearLabel(LATEST_COMPLETE_FY)} · apportioned from the reported total`}
          tooltip="Encounters are events, not unique people. This citizenship split is apportioned from the reported nationwide total using our own country weights, so it shows relative scale rather than CBP's own published nationality counts."
          provenance="modeled"
          source={SOURCE}
        >
          <HorizontalBarChart
            data={byCountry}
            labelKey="label"
            valueKey="value"
            colorByIndex
            height={320}
            valueLabel="Encounters"
            dataCaption="CBP nationwide encounters by nationality"
          />
        </ChartCard>

        <DataStatus
          sourceKey="cbp_encounters"
          surface="border"
          provenance="reported"
          publishedAt={UPDATED.cbp_encounters}
        />

        <MethodologyNote>
          Encounters count events at or near the border, including repeat encounters of the same person.
          They are not deportations and not a measure of unique individuals. Sector and citizenship detail
          follow CBP&rsquo;s published categories.
        </MethodologyNote>
      </div>
    </div>
  );
}
