import { RollupDetail } from "../../../views/Rollups";

export async function generateMetadata({ params }: { params: Promise<{ rollupId: string }> }) {
  const { rollupId } = await params;
  return { title: decodeURIComponent(rollupId) };
}

export default function Page() {
  return <RollupDetail />;
}
