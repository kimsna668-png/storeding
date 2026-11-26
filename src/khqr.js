import QRCode from 'qrcode';

/**
 * បង្កើត QR Code សម្រាប់បង់ប្រាក់
 * ក្នុង Production: អ្នកអាចភ្ជាប់ Bakong KHQR SDK ឬ Payment Gateway Webhook
 */
export async function createPaymentQR(billNumber, amount, merchantName = "KHMER STORE") {
  // ឧទាហរណ៍ទិន្នន័យ Deep-link ឬ KHQR Payload
  const payload = `KHQR://PAY?bill=${billNumber}&amount=${amount.toFixed(2)}&merchant=${encodeURIComponent(merchantName)}`;
  
  // បម្លែងជា Buffer រូបភាព PNG
  const qrBuffer = await QRCode.toBuffer(payload, {
    scale: 8,
    margin: 2
  });

  return { payload, qrBuffer };
}
