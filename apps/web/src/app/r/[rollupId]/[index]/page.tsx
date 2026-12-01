import { BatchDetail } from "../../../../views/BatchDetail";

export async function generateMetadata({ params }: { params: Promise<{ rollupId: string; index: string }> }) {
  const { rollupId, index } = await params;
  return { title: `Batch ${decodeURIComponent(index)} of ${decodeURIComponent(rollupId)}` };
}

export default function Page() {
  return <BatchDetail />;
}
