"use client";

import dynamic from "next/dynamic";

interface MonthlyPoint { month: string; revenue: number; expenses: number; }

const DashboardCharts = dynamic(() => import("./DashboardCharts"), {
  ssr: false,
  loading: () => (
    <div className="card mb-6 h-[360px] animate-pulse" />
  ),
});

export default function DashboardChartsLoader({ monthlyData }: { monthlyData: MonthlyPoint[] }) {
  return <DashboardCharts monthlyData={monthlyData} />;
}
