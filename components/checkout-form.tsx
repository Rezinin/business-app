"use client";

import { useEffect, useRef, useState } from "react";
import { useCart } from "@/lib/cart-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { recordMultipleSale } from "@/app/actions";
import { POSReceipt } from "./pos-receipt";
import { ReceiptDataPayload, BUSINESS_CONFIG } from "@/lib/receipt-utils";
import { saveOfflineSale, syncAllOfflineSales } from "@/lib/offline-sync";
import { createClient } from "@/lib/supabase/client";
import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";

interface Customer {
  id: string;
  name: string;
  phone: string | null;
}

interface CheckoutFormProps {
  onClose: () => void;
}

export function CheckoutForm({ onClose }: CheckoutFormProps) {
  const { items, getTotal, clearCart } = useCart();
  const router = useRouter();
  const [status, setStatus] = useState<"paid" | "pending">("paid");
  const [paymentMethod, setPaymentMethod] = useState<string>("Cash");
  const [otherPaymentLabel, setOtherPaymentLabel] = useState<string>("");
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [selectedCustomerId, setSelectedCustomerId] = useState("");
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [amountPaid, setAmountPaid] = useState(getTotal().toString());
  const [loading, setLoading] = useState(false);
  const [receiptData, setReceiptData] = useState<ReceiptDataPayload | null>(null);
  const [previewMode, setPreviewMode] = useState(false);
  const [saleConfirmed, setSaleConfirmed] = useState(false);
  const [salespersonName, setSalespersonName] = useState<string>("Current User");
  const supabase = createClient();
  const submittingRef = useRef(false);
  const saleConfirmedRef = useRef(false);
  const clientRequestIdRef = useRef<string>(
    `REQ-${Date.now()}-${Math.random().toString(36).slice(2, 10).toUpperCase()}`
  );

  useEffect(() => {
    saleConfirmedRef.current = saleConfirmed;
  }, [saleConfirmed]);

  // Clean up cart only when the checkout form closes or unmounts after a confirmed sale
  useEffect(() => {
    return () => {
      if (saleConfirmedRef.current) {
        clearCart();
      }
    };
  }, [clearCart]);

  const total = getTotal();
  const parsedAmountPaid = Number.isFinite(Number(amountPaid)) ? Number(amountPaid) : 0;
  const change = Math.max(0, parsedAmountPaid - total);
  const derivedStatus: "paid" | "pending" = parsedAmountPaid >= total ? "paid" : "pending";

  useEffect(() => {
    if (status !== derivedStatus) {
      setStatus(derivedStatus);
    }
  }, [derivedStatus, status]);

  // Load all customers from the database for fast lookup
  useEffect(() => {
    const loadCustomers = async () => {
      const { data, error } = await supabase
        .from("customers")
        .select("id, name, phone")
        .order("name", { ascending: true });

      if (error) {
        console.error("Failed to load customers:", error);
        return;
      }

      setCustomers((data as Customer[]) || []);
    };

    loadCustomers();
  }, [supabase]);

  // Load current authenticated user's profile to get the full name for receipts
  useEffect(() => {
    const loadSalesperson = async () => {
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (user?.id) {
          const { data: profile, error } = await supabase
            .from("profiles")
            .select("full_name")
            .eq("id", user.id)
            .single();

          if (!error && profile?.full_name) {
            setSalespersonName(profile.full_name);
          } else if (user.email) {
            setSalespersonName(user.email.split("@")[0]);
          }
        }
      } catch {
        // keep existing salespersonName
      }
    };

    loadSalesperson();
  }, [supabase]);

  useEffect(() => {
    if (!selectedCustomerId) return;

    const selectedCustomer = customers.find((customer) => customer.id === selectedCustomerId);
    if (selectedCustomer) {
      setCustomerName(selectedCustomer.name);
      setCustomerPhone(selectedCustomer.phone || "");
    }
  }, [customers, selectedCustomerId]);

  const handleDirectCharge = async () => {
    if (submittingRef.current || items.length === 0) return;
    submittingRef.current = true;
    setLoading(true);

    const saleItems = items.map((item) => ({
      productId: item.id,
      productName: item.name,
      quantity: item.quantity,
      price: item.price,
    }));
    const resolvedCustomer = customerName.trim() || "Walk-in Customer";
    const resolvedMethod = paymentMethod === "Other" ? (otherPaymentLabel || "Other") : paymentMethod;

    let confirmed = false;
    // DIRECT COMMIT: Always send directly to server action!
    // Do NOT short-circuit on navigator.onLine because browser flags frequently report false negatives
    try {
      const response = await recordMultipleSale({
        items: saleItems,
        customerId: selectedCustomerId || undefined,
        customerName: resolvedCustomer,
        customerPhone,
        status: derivedStatus,
        amountPaid: parsedAmountPaid,
        paymentMethod: resolvedMethod,
        clientRequestId: clientRequestIdRef.current,
      });

      if (response?.receipt?.receipt_data) {
        setReceiptData(response.receipt.receipt_data);
      } else {
        // Fallback receipt structure if response.receipt is empty
        const fallbackReceipt: ReceiptDataPayload = {
          receipt_number: `REC-${Date.now().toString().slice(-8)}`,
          business_name: BUSINESS_CONFIG.name,
          business_address: BUSINESS_CONFIG.address,
          business_phone: BUSINESS_CONFIG.phone,
          date: new Date().toLocaleDateString(),
          time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          items: items.map(item => ({
            name: item.name,
            quantity: item.quantity,
            unit_price: item.price,
            total_price: item.price * item.quantity,
          })),
          subtotal: total,
          tax: 0,
          total: total,
          payment_method: resolvedMethod,
          amount_paid: parsedAmountPaid,
          change: derivedStatus === "paid" ? change : undefined,
          customer_name: resolvedCustomer,
          customer_phone: customerPhone || undefined,
          salesperson_name: salespersonName || "Cashier",
          status: derivedStatus,
        };
        setReceiptData(fallbackReceipt);
      }
      confirmed = true;
      setSaleConfirmed(true);
      router.refresh();
    } catch (error: unknown) {
      console.warn("Direct server recording failed; fallback to local safety queue:", error);
      // Fallback: If network genuinely dropped mid-flight, save locally so cashier doesn't lose receipt
      const offlineResult = saveOfflineSale({
        items: saleItems,
        customerId: selectedCustomerId || undefined,
        customerName: resolvedCustomer,
        customerPhone,
        status: derivedStatus,
        amountPaid: parsedAmountPaid,
        paymentMethod: resolvedMethod,
        clientRequestId: clientRequestIdRef.current,
      });

      setReceiptData(offlineResult.receipt);
      confirmed = true;
      setSaleConfirmed(true);
      
      // Auto-trigger background sync attempt after short delay
      setTimeout(() => {
        syncAllOfflineSales().catch(console.error);
      }, 3000);
    } finally {
      setLoading(false);
      // Keep submittingRef locked once a sale is confirmed (online or queued) so rapid taps never re-fire
      if (!confirmed) {
        submittingRef.current = false;
      }
    }
  };

  // Show final confirmation & receipt print screen
  if (saleConfirmed && receiptData) {
    const isOfflineReceipt = receiptData.receipt_number?.startsWith("OFFLINE-");
    return (
      <div className="space-y-4">
        {isOfflineReceipt ? (
          <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 rounded-lg p-3 text-amber-900 dark:text-amber-200 text-sm font-medium">
            ⚡ <strong>Saved Locally in Offline Queue</strong>
            <p className="text-xs text-amber-700 dark:text-amber-300 mt-0.5">
              Receipt printed. Transaction will auto-sync to the cloud once network connectivity is restored.
            </p>
          </div>
        ) : (
          <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg p-3 text-green-800 dark:text-green-200 text-sm font-medium">
            ✓ Sale successfully recorded
          </div>
        )}
        <POSReceipt receipt={receiptData} compact={false} />
        <Button
          onClick={() => {
            clearCart();
            onClose();
          }}
          className="w-full bg-lime-600 hover:bg-lime-700 font-semibold text-white py-2.5 rounded-xl shadow-md"
        >
          Close & Start New Order
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Order Summary */}
      <div className="bg-muted p-4 rounded-lg space-y-2">
        <h4 className="font-semibold text-sm">Order Summary</h4>
        <div className="space-y-1 text-sm">
          {items.map((item) => (
            <div key={item.id} className="flex justify-between">
              <span>
                {item.name} × {item.quantity}
              </span>
              <span>₵{(item.price * item.quantity).toFixed(2)}</span>
            </div>
          ))}
        </div>
        <div className="border-t pt-2 flex justify-between font-bold">
          <span>Total:</span>
          <span>₵{total.toFixed(2)}</span>
        </div>
      </div>

      

      {/* Customer Info */}
      <div className="space-y-3">
        <div>
          <Label htmlFor="customerSelect">Existing Customer</Label>
          <Select
            value={selectedCustomerId}
            onValueChange={(value) => {
              setSelectedCustomerId(value);
            }}
          >
            <SelectTrigger id="customerSelect">
              <SelectValue placeholder="Select an existing customer" />
            </SelectTrigger>
            <SelectContent>
              {customers.map((customer) => (
                <SelectItem key={customer.id} value={customer.id}>
                  {customer.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div>
          <Label htmlFor="customerName">Customer Name</Label>
          <Input
            id="customerName"
            placeholder="Leave blank for walk-in customer"
            value={customerName}
            onChange={(e) => {
              setSelectedCustomerId("");
              setCustomerName(e.target.value);
            }}
          />
        </div>

        <div>
          <Label htmlFor="customerPhone">Phone (Optional)</Label>
          <Input
            id="customerPhone"
            placeholder="Customer phone number"
            value={customerPhone}
            onChange={(e) => {
              setSelectedCustomerId("");
              setCustomerPhone(e.target.value);
            }}
          />
        </div>
      </div>

      {/* Payment Info */}
      <div className="space-y-3">
        <div>
          <Label htmlFor="status">Payment Status</Label>
          <Select 
            value={status} 
            onValueChange={(v) => {
              setStatus(v as "paid" | "pending");
              if (v === "pending") {
                setAmountPaid("0");
              } else {
                setAmountPaid(total.toString());
              }
            }}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="paid">Paid</SelectItem>
              <SelectItem value="pending">Pending (Credit Sale)</SelectItem>
            </SelectContent>
          </Select>
            <p className="mt-1 text-xs text-orange-600 dark:text-orange-400">
              {status === "pending" 
                ? "Amount paid set to 0. Caution: If this is a partial payment, please input the actual amount paid below." 
                : "This will automatically switch based on the amount paid."}
            </p>
        </div>

        <div>
          <Label htmlFor="paymentMethod">Payment Method</Label>
          <Select value={paymentMethod} onValueChange={(v) => setPaymentMethod(v)}>
            <SelectTrigger id="paymentMethod">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="Cash">Cash</SelectItem>
              <SelectItem value="Mobile Money">Mobile Money</SelectItem>
              <SelectItem value="Other">Other</SelectItem>
            </SelectContent>
          </Select>

          {paymentMethod === "Other" && (
            <div className="mt-2">
              <Label htmlFor="otherPayment">Specify Payment Method</Label>
              <Input id="otherPayment" value={otherPaymentLabel} onChange={(e) => setOtherPaymentLabel(e.target.value)} placeholder="e.g., Voucher, Card" />
            </div>
          )}
        </div>

        <div>
          <Label htmlFor="amountPaid">Amount Paid</Label>
          <Input
            id="amountPaid"
            type="number"
            step="0.01"
            value={amountPaid}
            onChange={(e) => setAmountPaid(e.target.value)}
          />
        </div>

        {derivedStatus === "paid" && (
          <div className="text-sm p-2 bg-lime-50 dark:bg-lime-900/20 rounded text-lime-900 dark:text-lime-400">
            Change: ₵{change.toFixed(2)}
          </div>
        )}
      </div>

      {/* Checkout Button - Direct 1-Click Charge */}
      <Button
        type="button"
        onClick={handleDirectCharge}
        disabled={loading || saleConfirmed || items.length === 0}
        className="w-full bg-gradient-to-r from-lime-600 to-emerald-600 hover:from-lime-700 hover:to-emerald-700 text-white font-bold py-3 text-base rounded-xl shadow-md transition-all active:scale-[0.99]"
      >
        {loading ? (
          <>
            <Loader2 className="mr-2 h-5 w-5 animate-spin" />
            Processing & Recording Sale...
          </>
        ) : (
          `Complete & Record Sale (₵${total.toFixed(2)})`
        )}
      </Button>
    </div>
  );
}
