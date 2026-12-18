import { AgreementCertificateView } from "@/components/agreements/agreement-certificate";

export const dynamic = "force-dynamic";
export const metadata = { title: "Signing certificate" };

export default async function OperatorAgreementCertificatePage({ params }: { params: Promise<{ agreementId: string }> }) {
  const { agreementId } = await params;
  return <AgreementCertificateView agreementId={agreementId} surface="operator" />;
}
