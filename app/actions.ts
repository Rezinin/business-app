"use server";

import { createClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import {
  buildReceiptData,
  buildReceiptDataMultiple,
  buildDebtPaymentReceiptData,
} from "@/lib/receipt-utils";
import type { ReceiptDataPayload } from "@/lib/receipt-utils";

async function storeReceiptWithStatus(
  supabase: Awaited<ReturnType<typeof createClient>>,
  saleId: string,
  receiptNumber: string,
  receiptData: ReceiptDataPayload
): Promise<{ data: any; duplicateConflict?: boolean }> {
  try {
    const { data, error } = await supabase
      .from("receipts")
      .insert({
        sale_id: saleId,
        receipt_number: receiptNumber,
        receipt_data: receiptData,
      })
      .select()
      .single();

    if (error) {
      if (error.code === "23505") {
        return { data: null, duplicateConflict: true };
      }
      const message = error.message || "";
      if (message.includes("public.receipts") || message.includes("receipts")) {
        console.warn("Receipt table is unavailable; returning generated receipt data only.");
        return { data: null };
      }

      console.error("Receipt insert error:", error);
      return { data: null };
    }

    return { data };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "";
    if (message.includes("public.receipts") || message.includes("receipts")) {
      console.warn("Receipt table is unavailable; returning generated receipt data only.");
      return { data: null };
    }

    throw error;
  }
}

async function storeReceipt(
  supabase: Awaited<ReturnType<typeof createClient>>,
  saleId: string,
  receiptNumber: string,
  receiptData: ReceiptDataPayload
) {
  const { data } = await storeReceiptWithStatus(supabase, saleId, receiptNumber, receiptData);
  return data;
}

async function getAllowNegativeInventorySetting(supabase: Awaited<ReturnType<typeof createClient>>) {
  try {
    const { data, error } = await supabase
      .from("inventory_settings")
      .select("allow_negative_inventory")
      .eq("id", 1)
      .single();

    if (error || !data) {
      return false;
    }

    return Boolean(data.allow_negative_inventory);
  } catch {
    return false;
  }
}

async function assertManagerAccess(supabase: Awaited<ReturnType<typeof createClient>>, action = "perform this action") {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    throw new Error("Not authenticated");
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();

  if (profile?.role !== "manager") {
    throw new Error(`Permission denied: Only managers can ${action}`);
  }

  return user;
}

export async function updateInventoryPolicy(allowNegativeInventory: boolean) {
  const supabase = await createClient();
  await assertManagerAccess(supabase);

  const { error } = await supabase.from("inventory_settings").upsert({
    id: 1,
    allow_negative_inventory: allowNegativeInventory,
  });

  if (error) {
    throw new Error(`Failed to update inventory policy: ${error.message}`);
  }

  revalidatePath("/dashboard/manager");
  revalidatePath("/dashboard/salesperson");
}

export async function createProduct(formData: FormData) {
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return { success: false, error: "Not authenticated" };
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role, can_add_products")
    .eq("id", user.id)
    .single();

  if (profile?.role !== "manager" && !profile?.can_add_products) {
    return { success: false, error: "Permission denied: Only managers or authorized salespersons can create products." };
  }
  
  const name = ((formData.get("name") as string) || "").trim();
  const sku = (formData.get("sku") as string || "").trim();
  const barcode = (formData.get("barcode") as string || "").trim();
  const price = parseFloat(formData.get("price") as string);
  const quantity = parseInt(formData.get("quantity") as string);
  const description = (formData.get("description") as string || "").trim();

  if (!name) {
    return { success: false, error: "Product name is required." };
  }

  // Prevent duplicate product entries with the same name
  const { data: existingByName } = await supabase
    .from("inventory")
    .select("id, name")
    .ilike("name", name)
    .limit(1);

  if (existingByName && existingByName.length > 0) {
    return {
      success: false,
      error: `"${existingByName[0].name}" already exists in inventory. Use "Add Stock" instead of creating a duplicate item.`,
    };
  }

  const safePrice = Number.isFinite(price) && price >= 0 ? price : 0;
  const safeQuantity = Number.isFinite(quantity) ? quantity : 0;

  // If SKU is empty, auto-generate a clean internal code or use barcode
  const finalSku = sku || (barcode ? `SKU-${barcode.slice(-6)}` : `SKU-${Date.now().toString().slice(-6)}`);

  const insertPayload: Record<string, any> = {
    name,
    sku: finalSku,
    price: safePrice,
    quantity: safeQuantity,
    description,
  };
  if (barcode) {
    insertPayload.barcode = barcode;
  }

  let { data, error } = await supabase.from("inventory").insert(insertPayload).select().single();

  if (error && error.message?.includes("barcode")) {
    // Graceful fallback if barcode column does not exist yet
    delete insertPayload.barcode;
    const fallback = await supabase.from("inventory").insert(insertPayload).select().single();
    data = fallback.data;
    error = fallback.error;
  }

  if (error) {
    console.error("Error creating product:", error);
    if (error.code === "23505") {
      return { success: false, error: "A product with this SKU or Barcode already exists." };
    }
    return { success: false, error: error.message || "Failed to create product" };
  }

  revalidatePath("/dashboard/manager");
  revalidatePath("/dashboard/salesperson");
  return { success: true, product: data };
}

export async function updateProduct(formData: FormData) {
  const supabase = await createClient();
  
  const id = formData.get("id") as string;
  const name = formData.get("name") as string;
  const sku = (formData.get("sku") as string || "").trim();
  const barcode = (formData.get("barcode") as string || "").trim();
  const price = parseFloat(formData.get("price") as string);
  const quantity = parseInt(formData.get("quantity") as string);
  const description = formData.get("description") as string;

  const safePrice = Number.isFinite(price) && price >= 0 ? price : 0;
  const safeQuantity = Number.isFinite(quantity) ? quantity : 0;

  const updatePayload: Record<string, any> = {
    name,
    sku,
    price: safePrice,
    quantity: safeQuantity,
    description,
  };
  if (barcode !== undefined) {
    updatePayload.barcode = barcode || null;
  }

  let { error } = await supabase
    .from("inventory")
    .update(updatePayload)
    .eq("id", id);

  if (error && error.message?.includes("barcode")) {
    delete updatePayload.barcode;
    const fallback = await supabase.from("inventory").update(updatePayload).eq("id", id);
    error = fallback.error;
  }

  if (error) {
    console.error("Error updating product:", error);
    if (error.code === "23505") {
      return { success: false, error: "A product with this SKU or Barcode already exists." };
    }
    return { success: false, error: error.message || "Failed to update product" };
  }

  revalidatePath("/dashboard/manager");
  revalidatePath("/dashboard/salesperson");
  return { success: true };
}

export async function restockProduct(formData: FormData) {
  const supabase = await createClient();

  const id = formData.get("id") as string;
  const additionalQuantity = parseInt(formData.get("quantity") as string);

  // Fetch current product to get existing quantity
  const { data: product, error: fetchError } = await supabase
    .from("inventory")
    .select("quantity")
    .eq("id", id)
    .single();
    
  if (fetchError || !product) {
    console.error("Error fetching product for restock:", fetchError);
    throw new Error("Failed to fetch product for restock");
  }

  const newQuantity = product.quantity + additionalQuantity;
  const { error } = await supabase
    .from("inventory")
    .update({ quantity: newQuantity })
    .eq("id", id);

  if (error) {
    console.error("Error restocking product:", error);
    throw new Error("Failed to restock product");
  }

  revalidatePath("/dashboard/manager");
  revalidatePath("/dashboard/salesperson");
}

export async function assignProductBarcode(productId: string, barcode: string) {
  const supabase = await createClient();
  const trimmed = barcode.trim();
  if (!trimmed) {
    return { success: false, error: "Barcode cannot be empty" };
  }

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return { success: false, error: "Not authenticated" };
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role, can_pair_barcodes")
    .eq("id", user.id)
    .single();

  if (profile?.role !== "manager" && !profile?.can_pair_barcodes) {
    return { success: false, error: "Permission denied: Only managers or authorized salespersons can pair barcodes." };
  }

  let { error } = await supabase
    .from("inventory")
    .update({ barcode: trimmed })
    .eq("id", productId);

  if (error && error.message?.includes("barcode")) {
    // Graceful fallback if barcode column does not exist yet
    const fallback = await supabase
      .from("inventory")
      .update({ sku: trimmed })
      .eq("id", productId);
    error = fallback.error;
  }

  if (error) {
    console.error("Error assigning product barcode:", error);
    if (error.code === "23505") {
      return { success: false, error: "Another product already uses this barcode/SKU." };
    }
    return { success: false, error: error.message || "Failed to assign barcode" };
  }

  revalidatePath("/dashboard/manager");
  revalidatePath("/dashboard/salesperson");
  return { success: true };
}

export async function deleteProduct(id: string) {
  const supabase = await createClient();
  await assertManagerAccess(supabase, "delete products");

  const { error } = await supabase.from("inventory").delete().eq("id", id);

  if (error) {
    console.error("Error deleting product:", error);
    throw new Error("Failed to delete product");
  }

  revalidatePath("/dashboard/manager");
  revalidatePath("/dashboard/salesperson");
}

export async function createCustomer(name: string, phone: string) {
  const supabase = await createClient();
  const { data, error } = await supabase.from("customers").insert({ name, phone }).select().single();
  if (error) {
      console.error("Create customer error:", error);
      throw new Error(`Failed to create customer: ${error.message}`);
  }
  return data;
}

export async function recordSale(
  productId: string,
  quantity: number,
  price: number,
  customerId?: string,
  amountPaid?: number
) {
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  // Fetch product name
  const { data: product } = await supabase
    .from("inventory")
    .select("name, quantity")
    .eq("id", productId)
    .single();

  const productName = product?.name;
  const allowNegativeInventory = await getAllowNegativeInventorySetting(supabase);

  if (!allowNegativeInventory && (product?.quantity ?? 0) < quantity) {
    throw new Error("Not enough stock for this sale");
  }

  // Fetch salesperson name
  const { data: profile } = await supabase
    .from("profiles")
    .select("full_name")
    .eq("id", user.id)
    .single();

  // Fetch customer name if credit sale
  let customerName: string | undefined;
  let customerPhone: string | undefined;
  if (customerId) {
    const { data: customer } = await supabase
      .from("customers")
      .select("name, phone")
      .eq("id", customerId)
      .single();
    if (customer) {
      customerName = customer.name;
      customerPhone = customer.phone;
    }
  }

  const totalPrice = price * quantity;
  const rawPaid = amountPaid ?? totalPrice; // Default to full payment if not specified
  const paid = Math.min(rawPaid, totalPrice);
  const status = paid >= totalPrice ? 'paid' : 'pending';

  // 1. Record the sale
  const { data: sale, error: saleError } = await supabase.from("sales").insert({
    product_id: productId,
    product_name: productName,
    quantity: quantity,
    total_price: totalPrice,
    salesperson_id: user.id,
    customer_id: customerId,
    amount_paid: paid,
    status: status
  }).select().single();

  if (saleError) {
    console.error("Sale insert error:", saleError);
    throw new Error(`Failed to record sale: ${saleError.message}`);
  }

  // 2. Record initial payment if any
  if (paid > 0) {
      await supabase.from("payments").insert({
          sale_id: sale.id,
          amount: paid,
          recorded_by: user.id
      });
  }

  // 3. Generate and store receipt
  const receiptData = buildReceiptData(
    productName || "Unknown Product",
    price,
    quantity,
    customerId,
    customerName,
    customerPhone,
    profile?.full_name || "Unknown",
    rawPaid,
    status
  );

  const receipt = await storeReceipt(
    supabase,
    sale.id,
    receiptData.receipt_number,
    receiptData
  );

  // 4. Decrement inventory
  const { error: inventoryError } = await supabase.rpc('decrement_inventory', {
    row_id: productId,
    amount: quantity
  });

  if (inventoryError) {
     const { data: item } = await supabase.from("inventory").select("quantity").eq("id", productId).single();
     if (item) {
         const currentQty = Number.isFinite(item.quantity) ? item.quantity : 0;
         const { error: updateErr } = await supabase.from("inventory").update({ quantity: currentQty - quantity }).eq("id", productId);
         if (updateErr) {
           console.error("Error decrementing inventory:", updateErr);
         }
     }
  }

  revalidatePath("/dashboard/manager");
  revalidatePath("/dashboard/salesperson");

  // Return both sale and receipt data
  return {
    sale,
    receipt: receipt || { receipt_data: receiptData },
  };
}

export async function recordPayment(saleId: string, amount: number) {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error("Not authenticated");

    // Fetch cashier profile
    const { data: profile } = await supabase
        .from("profiles")
        .select("full_name")
        .eq("id", user.id)
        .single();
    const cashierName = profile?.full_name || "Cashier";

    // Get current sale status
    const { data: sale } = await supabase.from("sales").select("*").eq("id", saleId).single();
    if (!sale) throw new Error("Sale not found");

    const amountOwed = sale.total_price - (sale.amount_paid || 0);
    if (amount > amountOwed) {
        throw new Error(`Payment amount (₵${amount.toFixed(2)}) cannot exceed outstanding debt (₵${amountOwed.toFixed(2)})`);
    }

    const newAmountPaid = (sale.amount_paid || 0) + amount;
    const newStatus = newAmountPaid >= sale.total_price ? 'paid' : 'pending';

    // Update sale
    const { error: updateError } = await supabase
        .from("sales")
        .update({ amount_paid: newAmountPaid, status: newStatus })
        .eq("id", saleId);

    if (updateError) throw new Error("Failed to update sale");

    // Record payment
    await supabase.from("payments").insert({
        sale_id: saleId,
        amount: amount,
        recorded_by: user.id
    });

    // Fetch customer details if attached
    let customerName = "Valued Customer";
    let customerPhone = "";
    if (sale.customer_id) {
        const { data: cust } = await supabase
            .from("customers")
            .select("name, phone")
            .eq("id", sale.customer_id)
            .single();
        if (cust) {
            customerName = cust.name;
            customerPhone = cust.phone || "";
        }
    }

    // Build and store official debt payment receipt
    const previousDebt = sale.total_price - (sale.amount_paid || 0);
    const remainingDebt = Math.max(0, sale.total_price - newAmountPaid);
    const receiptData = buildDebtPaymentReceiptData(
        customerName,
        customerPhone || undefined,
        amount,
        previousDebt,
        remainingDebt,
        cashierName,
        "Cash"
    );

    const receipt = await storeReceipt(
        supabase,
        sale.id,
        receiptData.receipt_number,
        receiptData
    );

    revalidatePath("/dashboard/manager");
    revalidatePath("/dashboard/salesperson");

    return {
        success: true,
        receipt: receipt || { receipt_data: receiptData },
    };
}

export async function recordCustomerPayment(customerId: string, amount: number) {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error("Not authenticated");

    // Fetch cashier profile
    const { data: profile } = await supabase
        .from("profiles")
        .select("full_name")
        .eq("id", user.id)
        .single();
    const cashierName = profile?.full_name || "Cashier";

    // Fetch customer details
    const { data: customer } = await supabase
        .from("customers")
        .select("name, phone")
        .eq("id", customerId)
        .single();
    const customerName = customer?.name || "Customer";
    const customerPhone = customer?.phone || "";

    // Fetch all sales for this customer, oldest first
    const { data: sales, error: fetchError } = await supabase
        .from("sales")
        .select("*")
        .eq("customer_id", customerId)
        .order("created_at", { ascending: true });

    if (fetchError) throw new Error(`Failed to fetch sales: ${fetchError.message}`);
    if (!sales || sales.length === 0) throw new Error("No sales found for this customer");

    // Filter to only sales with outstanding debt (robust against status mismatches)
    const outstandingSales = sales.filter((sale) => (sale.amount_paid || 0) < sale.total_price);
    if (outstandingSales.length === 0) throw new Error("No pending debt found for this customer");

    // Validate that total payment doesn't exceed total debt
    const totalOutstanding = outstandingSales.reduce((sum, sale) => sum + (sale.total_price - (sale.amount_paid || 0)), 0);
    if (amount > totalOutstanding) {
        throw new Error(`Payment amount (₵${amount.toFixed(2)}) cannot exceed total outstanding debt (₵${totalOutstanding.toFixed(2)})`);
    }

    let remainingPayment = amount;

    for (const sale of outstandingSales) {
        if (remainingPayment <= 0) break;

        const amountOwed = sale.total_price - (sale.amount_paid || 0);
        const paymentForThisSale = Math.min(remainingPayment, amountOwed);

        if (paymentForThisSale > 0) {
            const newAmountPaid = (sale.amount_paid || 0) + paymentForThisSale;
            const newStatus = newAmountPaid >= sale.total_price ? 'paid' : 'pending';

            // Update sale
            const { error: updateError } = await supabase
                .from("sales")
                .update({ amount_paid: newAmountPaid, status: newStatus })
                .eq("id", sale.id);

            if (updateError) throw new Error("Failed to update sale");

            // Record payment
            await supabase.from("payments").insert({
                sale_id: sale.id,
                amount: paymentForThisSale,
                recorded_by: user.id
            });

            remainingPayment -= paymentForThisSale;
        }
    }

    // Build and store official customer debt payment receipt
    const newRemainingDebt = Math.max(0, totalOutstanding - amount);
    const receiptData = buildDebtPaymentReceiptData(
        customerName,
        customerPhone || undefined,
        amount,
        totalOutstanding,
        newRemainingDebt,
        cashierName,
        "Cash"
    );

    const receipt = await storeReceipt(
        supabase,
        outstandingSales[0].id,
        receiptData.receipt_number,
        receiptData
    );

    revalidatePath("/dashboard/manager");
    revalidatePath("/dashboard/salesperson");

    return {
        success: true,
        receipt: receipt || { receipt_data: receiptData },
    };
}

export async function deleteSale(saleId: string) {
    const supabase = await createClient();
    await assertManagerAccess(supabase, "delete or void sales");

    // Get sale details to restore inventory
    const { data: sale } = await supabase.from("sales").select("*").eq("id", saleId).single();
    if (!sale) throw new Error("Sale not found");

    // Restore inventory
    const { data: item } = await supabase.from("inventory").select("quantity").eq("id", sale.product_id).single();
    if (item) {
        await supabase.from("inventory").update({ quantity: item.quantity + sale.quantity }).eq("id", sale.product_id);
    }

    // Delete sale (cascade will delete payments)
    const { error } = await supabase.from("sales").delete().eq("id", saleId);

    if (error) {
        console.error("Error deleting sale:", error);
        throw new Error(`Failed to delete sale: ${error.message}`);
    }

    revalidatePath("/dashboard/manager");
    revalidatePath("/dashboard/salesperson");
}

export async function deleteUser(userId: string) {
    const supabase = await createClient();
    await assertManagerAccess(supabase, "delete users");

    const { error } = await supabase.from("profiles").delete().eq("id", userId);

    if (error) throw error;
    revalidatePath("/dashboard/manager");
}

export async function verifyUser(userId: string) {
  const supabase = await createClient();
  await assertManagerAccess(supabase, "verify users");

  const { error } = await supabase
    .from("profiles")
    .update({ verified: true })
    .eq("id", userId);

  if (error) {
    console.error("Error verifying user:", error);
    throw new Error("Failed to verify user");
  }

  revalidatePath("/dashboard/manager");
}

export async function toggleSalespersonProductAccess(userId: string, canAdd: boolean) {
  const supabase = await createClient();
  await assertManagerAccess(supabase, "modify product permissions");

  const { error } = await supabase
    .from("profiles")
    .update({ can_add_products: canAdd })
    .eq("id", userId);

  if (error) {
    console.error("Error updating salesperson permissions:", error);
    throw new Error("Failed to update permissions");
  }

  revalidatePath("/dashboard/manager");
}

export async function toggleSalespersonBarcodeAccess(userId: string, canPair: boolean) {
  const supabase = await createClient();
  await assertManagerAccess(supabase, "modify barcode pairing permissions");

  const { error } = await supabase
    .from("profiles")
    .update({ can_pair_barcodes: canPair })
    .eq("id", userId);

  if (error) {
    console.error("Error updating salesperson barcode permissions:", error);
    throw new Error("Failed to update barcode pairing permissions");
  }

  revalidatePath("/dashboard/manager");
  revalidatePath("/dashboard/salesperson");
}

export async function toggleUserBlock(userId: string, blocked: boolean) {
  const supabase = await createClient();
  await assertManagerAccess(supabase, "suspend or unblock users");

  const { error } = await supabase
    .from("profiles")
    .update({ blocked })
    .eq("id", userId);

  if (error) {
    console.error("Error toggling user block:", error);
    throw new Error("Failed to update user block status");
  }

  revalidatePath("/dashboard/manager");
}

export async function recordMultipleSale(data: {
  items: Array<{ productId: string; productName: string; quantity: number; price: number }>;
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  status: "paid" | "pending";
  amountPaid: number;
  paymentMethod?: string;
  businessLogo?: string;
  clientRequestId?: string;
}) {
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  const sanitizedClientRequestId = data.clientRequestId
    ? data.clientRequestId.replace(/[^a-zA-Z0-9_-]/g, "")
    : "";
  const idempotentReceiptNumber = sanitizedClientRequestId
    ? `REC-${sanitizedClientRequestId}`
    : undefined;

  // Idempotency guard: if this checkout/offline-sync request was already recorded,
  // return the existing sale and receipt without inserting duplicates or double-decrementing inventory.
  if (idempotentReceiptNumber) {
    const { data: existingReceipt } = await supabase
      .from("receipts")
      .select("*")
      .eq("receipt_number", idempotentReceiptNumber)
      .maybeSingle();

    if (existingReceipt) {
      const { data: existingSale } = existingReceipt.sale_id
        ? await supabase
            .from("sales")
            .select("*")
            .eq("id", existingReceipt.sale_id)
            .maybeSingle()
        : { data: null };

      return {
        sale: existingSale || { id: existingReceipt.sale_id },
        receipt: existingReceipt,
      };
    }
  }

  // Fetch salesperson name
  const { data: profile } = await supabase
    .from("profiles")
    .select("full_name")
    .eq("id", user.id)
    .single();

  // Calculate totals
  const subtotal = data.items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const totalPrice = subtotal;
  const status = data.amountPaid >= totalPrice ? 'paid' : 'pending';
  const allowNegativeInventory = await getAllowNegativeInventorySetting(supabase);

  if (!allowNegativeInventory) {
    const inventoryIds = data.items.map((item) => item.productId);
    const { data: inventoryRows, error: inventoryLookupError } = await supabase
      .from("inventory")
      .select("id, quantity")
      .in("id", inventoryIds);

    if (inventoryLookupError) {
      throw new Error(`Failed to validate inventory: ${inventoryLookupError.message}`);
    }

    const quantityById = new Map((inventoryRows || []).map((item) => [item.id, item.quantity]));

    for (const item of data.items) {
      const availableQuantity = Number(quantityById.get(item.productId) ?? 0);
      if (availableQuantity < item.quantity) {
        throw new Error(`Not enough stock for ${item.productName}`);
      }
    }
  }

  let resolvedCustomerName = data.customerName || "Walk-in Customer";
  let resolvedCustomerPhone = data.customerPhone || "";

  if (data.customerId) {
    const { data: customer, error: customerError } = await supabase
      .from("customers")
      .select("name, phone")
      .eq("id", data.customerId)
      .single();

    if (customerError) {
      throw new Error(`Failed to load customer: ${customerError.message}`);
    }

    resolvedCustomerName = customer?.name || resolvedCustomerName;
    resolvedCustomerPhone = customer?.phone || resolvedCustomerPhone;
  }

  // 0. Create or find customer if provided (for credit sales)
  let customerId = data.customerId || null;
  if (!customerId && data.customerName && data.customerName !== "Walk-in Customer") {
    const { data: existingCustomer } = await supabase
      .from("customers")
      .select("id")
      .eq("name", data.customerName)
      .maybeSingle();

    if (existingCustomer) {
      customerId = existingCustomer.id;
    } else {
      const { data: newCustomer, error: customerError } = await supabase
        .from("customers")
        .insert({ name: data.customerName, phone: data.customerPhone || "" })
        .select()
        .single();

      if (customerError) {
        console.error("Customer creation error:", customerError);
        throw new Error(`Failed to create customer: ${customerError.message}`);
      }

      customerId = newCustomer.id;
    }
  }

  // 1. Create individual sale records for each item (not aggregated)
  const salesToReturn = [];
  const firstSale = { id: "", receipt_number: "", receipt_data: null };
  
  let remainingPayment = Math.min(data.amountPaid, totalPrice);

  for (let index = 0; index < data.items.length; index++) {
    const item = data.items[index];
    const itemTotalPrice = item.price * item.quantity;

    // Distribute remainingPayment sequentially (waterfall) across items
    const itemAmountPaid = Math.min(remainingPayment, itemTotalPrice);
    remainingPayment = Math.max(0, remainingPayment - itemAmountPaid);

    const itemStatus = itemAmountPaid >= itemTotalPrice ? 'paid' : 'pending';

    const { data: sale, error: saleError } = await supabase.from("sales").insert({
      product_id: item.productId,
      product_name: item.productName,
      quantity: item.quantity,
      total_price: itemTotalPrice,  // Price for THIS item only
      salesperson_id: user.id,
      customer_id: customerId,  // Set customer_id for credit sales
      amount_paid: itemAmountPaid,
      status: itemStatus
    }).select().single();

    if (saleError) {
      console.error("Sale insert error:", saleError);
      throw new Error(`Failed to record sale: ${saleError.message}`);
    }

    salesToReturn.push(sale);
    if (salesToReturn.length === 1) {
      firstSale.id = sale.id;
    }
  }

  // 2. Record payment in payments table for each sale item that has non-zero amount_paid
  for (const sale of salesToReturn) {
    if (sale.amount_paid > 0) {
      const { error: paymentError } = await supabase.from("payments").insert({
        sale_id: sale.id,
        amount: sale.amount_paid,
        recorded_by: user.id
      });

      if (paymentError) {
        console.error("Payment insert error:", paymentError);
        throw new Error(`Failed to record payment: ${paymentError.message}`);
      }
    }
  }

  // 3. Build and store receipt with all items
  const receiptData = buildReceiptDataMultiple(
    data.items.map((item) => ({
      name: item.productName,
      price: item.price,
      quantity: item.quantity,
    })),
    resolvedCustomerName,
    resolvedCustomerPhone,
    profile?.full_name || "Unknown",
    data.amountPaid,
    status,
    data.paymentMethod,
    data.businessLogo
  );

  if (idempotentReceiptNumber) {
    receiptData.receipt_number = idempotentReceiptNumber;
    receiptData.client_request_id = data.clientRequestId;
  }

  const { data: receipt, duplicateConflict } = await storeReceiptWithStatus(
    supabase,
    firstSale.id,
    receiptData.receipt_number,
    receiptData
  );

  if (duplicateConflict && idempotentReceiptNumber) {
    // Concurrent duplicate submission hit unique receipt constraint; roll back our newly inserted sales before touching inventory.
    const insertedSaleIds = salesToReturn.map((s) => s.id);
    if (insertedSaleIds.length > 0) {
      await supabase.from("sales").delete().in("id", insertedSaleIds);
    }

    const { data: winningReceipt } = await supabase
      .from("receipts")
      .select("*")
      .eq("receipt_number", idempotentReceiptNumber)
      .maybeSingle();

    const { data: winningSale } = winningReceipt?.sale_id
      ? await supabase
          .from("sales")
          .select("*")
          .eq("id", winningReceipt.sale_id)
          .maybeSingle()
      : { data: null };

    return {
      sale: winningSale || salesToReturn[0],
      receipt: winningReceipt || { receipt_data: receiptData },
    };
  }

  // 4. Decrement inventory for all items
  for (const item of data.items) {
    const { error: inventoryError } = await supabase.rpc('decrement_inventory', {
      row_id: item.productId,
      amount: item.quantity
    });

    if (inventoryError) {
       const { data: invItem } = await supabase.from("inventory").select("quantity").eq("id", item.productId).single();
       if (invItem) {
           const currentQty = Number.isFinite(invItem.quantity) ? invItem.quantity : 0;
           const { error: updateErr } = await supabase.from("inventory").update({ quantity: currentQty - item.quantity }).eq("id", item.productId);
           if (updateErr) {
             console.error(`Error decrementing inventory for ${item.productName}:`, updateErr);
           }
       }
    }
  }

  revalidatePath("/dashboard/manager");
  revalidatePath("/dashboard/salesperson");

  // Return first sale and receipt data
  return {
    sale: salesToReturn[0],
    receipt: receipt || { receipt_data: receiptData },
  };
}

