// import { controllerWrapper } from "../utils/wrappers";
import mongoose from "mongoose";
import { paginateQuery } from "../utils/pagination.js";
import { reachesAllStores } from "../utils/permissions.js";
import Store from "../models/store.model.js";
import Order from "../models/order.model.js";
import Product from "../models/product.model.js";
import User from "../models/user.model.js";
import { v2 as cloudinary } from "cloudinary";
import { controllerWrapper } from "../utils/wrappers.js";

// Configure Cloudinary. No hardcoded fallbacks — the previous fallback
// values were a committed secret. Missing env throws at first upload.
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

// Helper function to upload file to Cloudinary
const uploadToCloudinary = (buffer, folder = "vendor-documents") => {
  return new Promise((resolve, reject) => {
    cloudinary.uploader
      .upload_stream(
        {
          resource_type: "auto",
          folder: folder,
        },
        (error, result) => {
          if (error) {
            reject(error);
          } else {
            resolve(result.secure_url);
          }
        }
      )
      .end(buffer);
  });
};

// ============= Vendor Registration Controllers =============

export const registerVendor = controllerWrapper(
  "registerVendor",
  async (req, res) => {
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
      // Debug: log incoming body keys and uploaded file fields (no sensitive data)
      try {
        console.log(
          "registerVendor called with body keys:",
          Object.keys(req.body || {}).filter((k) => k !== "password")
        );
        if (req.files)
          console.log("registerVendor uploaded files:", Object.keys(req.files));
      } catch (logErr) {
        console.error("Error logging registerVendor request:", logErr);
      }
      const {
        // Business Information
        businessName,
        businessType,
        commercialRegistrationNumber,
        taxNumber,

        // Legal Entity Information
        legalEntityType,
        licenseNumber,
        companyName,
        companyAddress,
        issueDate,
        expiryDate,
        allowedActivities,

        // Contact Information
        contactPersonName,
        email,
        phone,
        alternativePhone,

        // Address Information
        address,
        city,
        governorate,
        postalCode,

        // Business Details
        businessDescription,
        productCategories,
        expectedMonthlyVolume,

        // Store Information
        storeName,
        storeDescription,

        // Account Information
        accountEmail,
        password,

        // Agreement
        termsAccepted,
        privacyPolicyAccepted,
      } = req.body;

      // Validation
      if (
        !businessName ||
        !businessType ||
        !legalEntityType ||
        !licenseNumber ||
        !companyName ||
        !companyAddress ||
        !issueDate ||
        !expiryDate ||
        !contactPersonName ||
        !email ||
        !phone ||
        !address ||
        !city ||
        !governorate ||
        !businessDescription ||
        !storeName ||
        !accountEmail ||
        !password
      ) {
        await session.abortTransaction();
        session.endSession();
        return res.status(400).json({
          success: false,
          message: "All required fields must be filled",
        });
      }

      if (![true, "true"].includes(termsAccepted) || ![true, "true"].includes(privacyPolicyAccepted)) {
        await session.abortTransaction();
        session.endSession();
        return res.status(400).json({
          success: false,
          message: "Terms and privacy policy must be accepted",
        });
      }

      const digits = String(phone).trim().replace(/[\s()-]/g, "");
      const accountPhone = /^01\d{9}$/.test(digits) ? `+20${digits.slice(1)}` : digits;
      if (!/^\+201\d{9}$/.test(accountPhone)) {
        await session.abortTransaction();
        session.endSession();
        return res.status(400).json({ success: false, message: "Enter a valid Egyptian mobile number" });
      }

      // Validate dates (avoid creating invalid Date objects)
      const parsedIssueDate = issueDate ? new Date(issueDate) : null;
      const parsedExpiryDate = expiryDate ? new Date(expiryDate) : null;
      if (parsedIssueDate && isNaN(parsedIssueDate.getTime())) {
        await session.abortTransaction();
        session.endSession();
        return res
          .status(400)
          .json({ success: false, message: "Invalid issueDate" });
      }
      if (parsedExpiryDate && isNaN(parsedExpiryDate.getTime())) {
        await session.abortTransaction();
        session.endSession();
        return res
          .status(400)
          .json({ success: false, message: "Invalid expiryDate" });
      }

      // Check if user with account email already exists
      const existingUser = await User.findOne({ email: accountEmail }).session(
        session
      );
      if (existingUser) {
        await session.abortTransaction();
        session.endSession();
        return res.status(400).json({
          success: false,
          message: "User with this email already exists",
        });
      }

      // Check if store with business name already exists
      const existingStore = await Store.findOne({ businessName }).session(
        session
      );
      if (existingStore) {
        await session.abortTransaction();
        session.endSession();
        return res.status(400).json({
          success: false,
          message: "Store with this business name already exists",
        });
      }

      // Parse productCategories if it's a string
      let parsedCategories = productCategories;
      if (typeof productCategories === "string") {
        try {
          parsedCategories = JSON.parse(productCategories);
        } catch (error) {
          parsedCategories = [];
        }
      }

      // Create user account for vendor
      // NOTE: the User model has a pre-save hook that hashes the password.
      // Do not hash here or the password will be double-hashed and login will fail.
      const user = new User({
        email: accountEmail,
        password: password,
        name: contactPersonName,
        phoneNumber: accountPhone,
        role: "store",
        isVerified: false,
        active: false,
      });

      await user.save({ session });

      // Handle document uploads (if files are uploaded)
      const documents = {};
      if (req.files) {
        try {
          if (req.files.commercialRegistrationDocument) {
            documents.commercialRegistration = await uploadToCloudinary(
              req.files.commercialRegistrationDocument[0].buffer,
              "vendor-documents/commercial-registration"
            );
          }
          if (req.files.taxCardDocument) {
            documents.taxCard = await uploadToCloudinary(
              req.files.taxCardDocument[0].buffer,
              "vendor-documents/tax-card"
            );
          }
          if (req.files.nationalIdDocument) {
            documents.nationalId = await uploadToCloudinary(
              req.files.nationalIdDocument[0].buffer,
              "vendor-documents/national-id"
            );
          }
          if (req.files.bankStatementDocument) {
            documents.bankStatement = await uploadToCloudinary(
              req.files.bankStatementDocument[0].buffer,
              "vendor-documents/bank-statement"
            );
          }
          if (req.files.storeLogo) {
            documents.storeLogo = await uploadToCloudinary(
              req.files.storeLogo[0].buffer,
              "vendor-logos"
            );
          }
        } catch (uploadError) {
          console.error("File upload error:", uploadError);
          await session.abortTransaction();
          session.endSession();
          return res.status(500).json({
            success: false,
            message: "Error uploading files. Please try again.",
            error: uploadError.message,
          });
        }
      }

      // Create store/vendor record
      const store = new Store({
        // Basic Store Information
        name: storeName,
        email: email,
        phone: phone,
        alternativePhone: alternativePhone,
        description: storeDescription,
        owner: user._id,
        logo: documents.storeLogo,

        // Business Information
        businessName,
        businessType,
        businessDescription,
        commercialRegistrationNumber,
        taxNumber,

        // Legal Entity Information
        legalEntityType,
        licenseNumber,
        companyName,
        companyAddress,
        issueDate: new Date(issueDate),
        expiryDate: new Date(expiryDate),
        allowedActivities,

        // Contact Information
        contactPersonName,

        // Address Information
        address,
        city,
        governorate,
        postalCode,

        // Product and Business Details
        productCategories: parsedCategories,
        expectedMonthlyVolume: expectedMonthlyVolume
          ? Number(expectedMonthlyVolume)
          : 0,

        // Documents
        documents,

        // Agreement Acceptance
        termsAccepted: Boolean(termsAccepted),
        privacyPolicyAccepted: Boolean(privacyPolicyAccepted),

        // Store Status
        status: "pending",
        isActive: false,
      });

      try {
        await store.save({ session });
      } catch (saveErr) {
        console.error("Store save error:", saveErr);
        await session.abortTransaction();
        session.endSession();
        // If mongoose validation error, return 400 with details
        if (saveErr.name === "ValidationError") {
          const errors = Object.keys(saveErr.errors || {}).reduce(
            (acc, key) => {
              acc[key] = saveErr.errors[key].message;
              return acc;
            },
            {}
          );
          return res.status(400).json({
            success: false,
            message: "Store validation failed",
            errors,
          });
        }
        // other errors
        return res.status(500).json({
          success: false,
          message: "Failed to save store",
          error: saveErr.message,
        });
      }

      // Commit the transaction
      await session.commitTransaction();
      session.endSession();

      // Return success response
      res.status(201).json({
        success: true,
        message:
          "Vendor registration submitted successfully. Your application will be reviewed.",
        vendor: {
          _id: store._id,
          businessName: store.businessName,
          storeName: store.name,
          status: store.status,
          email: store.email,
          phone: store.phone,
          createdAt: store.createdAt,
        },
        user: {
          _id: user._id,
          email: user.email,
          name: user.name,
          role: user.role,
        },
      });
    } catch (error) {
      console.error("Vendor registration error:", error);
      await session.abortTransaction();
      session.endSession();
      res.status(500).json({
        success: false,
        message: "Internal server error during registration",
        error: error.message,
      });
    }
  }
);

export const getAllVendors = controllerWrapper(
  "getAllVendors",
  async (req, res) => {
    /*
      Authorisation is the route's now — `adminOrPermission("vendors.view")`.

      The inline test that stood here was `role === "admin" || "super_admin"`,
      which is not the same question as "may this account see vendors": it
      admitted no custom staff role however Roles & Access was configured, so
      the Vendors permission group in that screen decided nothing. It also sat
      on only two of the vendor endpoints, which is how `getVendorById` came
      to have no check at all. One guard, on the route, where it can be read
      off the route table.
    */
    const { page, limit, status } = req.query;
    let query = Store.find().populate("owner", "name email phoneNumber");

    if (status) {
      query = query.where("status").equals(status);
    }

    const vendors = await paginateQuery(page, limit, query);
    if (!vendors.success) return res.status(400).json(vendors);

    res.status(200).json(vendors);
  }
);

// export const getStoreByUserId = controllerWrapper(
//   "getStoreByUserId",
//   async (req, res) => {
//     // If userId param provided, return that user's store. Otherwise return current user's store.
//     const userIdParam = req.params?.userId;
//     const ownerId = userIdParam || req.user?._id;
//     if (!ownerId)
//       return res.status(400).json({ message: "User ID is required" });
//     const store = await Store.findOne({ owner: ownerId }).populate("owner");
//     if (!store) return res.status(404).json({ message: "Store not found" });

//     res.status(200).json(store);
//   }
// );

export const getVendorById = controllerWrapper(
  "getVendorById",
  async (req, res) => {
    const { vendorId } = req.params;

    const vendor = await Store.findById(vendorId).populate(
      "owner",
      "name email phoneNumber role"
    );
    if (!vendor) {
      return res.status(404).json({
        success: false,
        message: "Vendor not found",
      });
    }

    res.status(200).json({
      success: true,
      vendor,
    });
  }
);

export const approveVendor = controllerWrapper(
  "approveVendor",
  async (req, res) => {
    // Authorisation is the route's — see the note above these six in
    // store.route.js. The inline `role === "admin"` test that stood here
    // could not be granted from Roles & Access, which is what made the
    // Vendors permission group decorative.
    const { vendorId } = req.params;

    const vendor = await Store.findById(vendorId);
    if (!vendor) {
      return res.status(404).json({
        success: false,
        message: "Vendor not found",
      });
    }

    vendor.status = "approved";
    vendor.isActive = true;
    vendor.approvedAt = new Date();
    await vendor.save();

    // Also activate the user account
    await User.findByIdAndUpdate(vendor.owner, {
      isVerified: true,
      active: true,
    });

    res.status(200).json({
      success: true,
      message: "Vendor approved successfully",
      vendor,
    });
  }
);

export const rejectVendor = controllerWrapper(
  "rejectVendor",
  async (req, res) => {
    // Authorisation is the route's — see the note above these six in
    // store.route.js. The inline `role === "admin"` test that stood here
    // could not be granted from Roles & Access, which is what made the
    // Vendors permission group decorative.
    const { vendorId } = req.params;
    const { reason } = req.body;

    if (!reason) {
      return res.status(400).json({
        success: false,
        message: "Rejection reason is required",
      });
    }

    const vendor = await Store.findById(vendorId);
    if (!vendor) {
      return res.status(404).json({
        success: false,
        message: "Vendor not found",
      });
    }

    vendor.status = "rejected";
    vendor.rejectionReason = reason;
    vendor.rejectedAt = new Date();
    await vendor.save();

    res.status(200).json({
      success: true,
      message: "Vendor rejected successfully",
      vendor,
    });
  }
);

export const suspendVendor = controllerWrapper(
  "suspendVendor",
  async (req, res) => {
    // Authorisation is the route's — see the note above these six in
    // store.route.js. The inline `role === "admin"` test that stood here
    // could not be granted from Roles & Access, which is what made the
    // Vendors permission group decorative.
    const { vendorId } = req.params;

    const vendor = await Store.findById(vendorId);
    if (!vendor) {
      return res.status(404).json({
        success: false,
        message: "Vendor not found",
      });
    }

    vendor.status = "suspended";
    vendor.isActive = false;
    await vendor.save();

    // Also deactivate the user account
    await User.findByIdAndUpdate(vendor.owner, { active: false });

    res.status(200).json({
      success: true,
      message: "Vendor suspended successfully",
      vendor,
    });
  }
);

export const updateVendorStatus = controllerWrapper(
  "updateVendorStatus",
  async (req, res) => {
    // Authorisation is the route's — see the note above these six in
    // store.route.js. The inline `role === "admin"` test that stood here
    // could not be granted from Roles & Access, which is what made the
    // Vendors permission group decorative.
    const { vendorId } = req.params;
    const { status } = req.body;

    if (
      !["pending", "approved", "rejected", "suspended", "active"].includes(
        status
      )
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid status",
      });
    }

    const vendor = await Store.findById(vendorId);
    if (!vendor) {
      return res.status(404).json({
        success: false,
        message: "Vendor not found",
      });
    }

    vendor.status = status;
    if (status === "approved" || status === "active") {
      vendor.isActive = true;
      if (!vendor.approvedAt) vendor.approvedAt = new Date();
    } else {
      vendor.isActive = false;
    }

    await vendor.save();

    /*
      The owner's account has to move with the store.

      This endpoint is the one the dashboard's vendor pages actually call, and
      it only ever wrote Store fields. `registerVendor` creates the owner with
      `isVerified: false, active: false`, and `suspendVendor` sets
      `active: false` — so approving a vendor from the status dropdown left
      their account exactly as it was. The vendor signed in, got
      EMAIL_NOT_VERIFIED with no code ever sent, and after a manual resend hit
      "Account is inactive" on every protected route. Nothing on either screen
      explained why, and suspended → approved left the account dead for good.

      `approveVendor` beside this has done it correctly all along; the two had
      simply drifted, and the UI calls this one.
    */
    await User.findByIdAndUpdate(
      vendor.owner,
      status === "approved" || status === "active"
        ? { isVerified: true, active: true }
        : { active: false }
    );

    res.status(200).json({
      success: true,
      message: `Vendor status updated to ${status}`,
      vendor,
    });
  }
);

/*
  `deleteVendor` used to live here and had no route.

  Nothing in the route table registered `DELETE /stores/vendors/:vendorId`, so
  every call fell through and 404'd — and two admin screens, AllVendors and
  RejectedVendors, had a Delete button wired to it. Pressing it did nothing
  and said so only after the store learned to rethrow.

  It is gone rather than given a route. A hard delete of a store leaves its
  products and its orders pointing at a document that no longer exists, and
  the shop already has the operation it wants: `safeDeleteVendor`, which the
  third screen was using all along. All three use it now.
*/

export const safeDeleteVendor = controllerWrapper(
  "safeDeleteVendor",
  async (req, res) => {
    // Authorisation is the route's — see the note above these six in
    // store.route.js. The inline `role === "admin"` test that stood here
    // could not be granted from Roles & Access, which is what made the
    // Vendors permission group decorative.
    const { vendorId } = req.params;

    const vendor = await Store.findById(vendorId);
    if (!vendor) {
      return res.status(404).json({
        success: false,
        message: "Vendor not found",
      });
    }

    // Soft delete
    vendor.deleted = true;
    vendor.isActive = false;
    await vendor.save();

    // Also deactivate the user account
    await User.findByIdAndUpdate(vendor.owner, {
      active: false,
      deleted: true,
    });

    res.status(200).json({
      success: true,
      message: "Vendor soft deleted successfully",
    });
  }
);

export const restoreVendor = controllerWrapper(
  "restoreVendor",
  async (req, res) => {
    // Authorisation is the route's — see the note above these six in
    // store.route.js. The inline `role === "admin"` test that stood here
    // could not be granted from Roles & Access, which is what made the
    // Vendors permission group decorative.
    const { vendorId } = req.params;

    const vendor = await Store.findById(vendorId);
    if (!vendor) {
      return res.status(404).json({
        success: false,
        message: "Vendor not found",
      });
    }

    // Restore vendor
    vendor.deleted = false;
    vendor.isActive = true;
    await vendor.save();

    // Also reactivate the user account
    await User.findByIdAndUpdate(vendor.owner, {
      active: true,
      deleted: false,
    });

    res.status(200).json({
      success: true,
      message: "Vendor restored successfully",
    });
  }
);

// ============= Existing Store Controllers =============

/*
  What a shop page is allowed to know about a store.

  `GET /api/stores` and `GET /api/stores/:id` carry no `protectRoute` — they
  are the storefront's vendor pages, and they were returning the whole Store
  document. A Store holds the vendor's onboarding file: Cloudinary URLs for
  their national ID, tax card, commercial registration and bank statement, and
  a `payoutDetails` block with their IBAN, InstaPay handle and wallet number.
  All of it was one unauthenticated request away, and the id needed for the
  second endpoint was handed out by the first.

  The owner populate was trimmed to `name` at some point for exactly this
  reason. The store body itself was never trimmed, which is the larger half.

  A whitelist, not a blacklist: fields added to this schema later — and the
  reason to add a field to a vendor record is usually that it is sensitive —
  stay out of the public response until someone puts them here deliberately.
*/
const PUBLIC_STORE_FIELDS =
  "name slug description logo banner slider socialLinks about story features rating totalReviews isActive createdAt owner";

/*
  The store this request is allowed to act on.

  Four lifecycle endpoints — safeDelete, restore, activate, deactivate — took
  an `:id` and never asked whose store it was, behind `adminOrStoreRoute`,
  which admits every approved vendor. So any vendor could soft-delete any
  other store, and `protectRoute` refuses a `store` user whose store is
  deleted: one request locked a competitor out of their own account. The same
  call against the house store took the shop's own catalogue with it.

  Admins reach any store. A vendor reaches theirs and nothing else, and the
  `:id` they send is checked rather than trusted.
*/
const storeForRequest = async (req, id) => {
  if (await reachesAllStores(req.user)) {
    const store = id ? await Store.findById(id) : null;
    return { store, scopedToOwn: false };
  }
  const own = await Store.findOne({ owner: req.user._id });
  if (!own) return { store: null, scopedToOwn: true };
  // An id that is not theirs is answered as "not found" rather than
  // "not yours" — the latter confirms the store exists.
  if (id && String(own._id) !== String(id)) return { store: null, scopedToOwn: true };
  return { store: own, scopedToOwn: true };
};

export const getAllStores = controllerWrapper(
  "getAllStores",
  async (req, res) => {
    const { page, limit } = req.query;
    // Public and unauthenticated — see PUBLIC_STORE_FIELDS.
    const query = Store.find({ deleted: { $ne: true } })
      .select(PUBLIC_STORE_FIELDS)
      .populate("owner", "name");
    const users = await paginateQuery(page, limit, query);
    if (!users.success) return res.status(400).json(users);
    res.status(200).json(users);
  }
);
export const getStoreByUserId = controllerWrapper(
  "getStoreByUserId",
  async (req, res) => {
    try {
      const userId = req.user && req.user._id;
      console.log("getStoreByUserId called for userId:", userId);
      if (!userId)
        return res
          .status(400)
          .json({ success: false, message: "User id is required" });

      const store = await Store.findOne({ owner: userId });
      console.log("found store:", !!store);
      if (store) console.log("store owner:", store.owner);
      if (!store)
        return res
          .status(404)
          .json({ success: false, message: "Store not found" });

      // Return a plain JSON-safe object
      res.status(200).json({ success: true, store: store.toObject() });
    } catch (err) {
      console.error("Error in getStoreByUserId:", err);
      res
        .status(500)
        .json({ success: false, message: "Server error", error: err.message });
    }
  }
);
export const getStoreById = controllerWrapper(
  "getStoreById",
  async (req, res) => {
    const { id } = req.params;
    // Public, unauthenticated. A bare populate returned the owner's whole user
    // document — password hash, email, role, loyalty points, cart, Google id —
    // to anybody who asked, with the id available from the public store list.
    // A shop page needs the owner's name and nothing else.
    const store = await Store.findById(id)
      .select(PUBLIC_STORE_FIELDS)
      .populate("owner", "name");
    if (!store) return res.status(404).json({ message: "Store not found" });
    res.status(200).json(store);
  }
);
export const createStore = controllerWrapper(
  "createStore",
  async (req, res) => {
    const existingStore = await Store.findOne({ owner: req.user._id });
    if (existingStore)
      return res.status(400).json({
        success: false,
        message: "Store already exists for this user",
      });
    // todo specify allowed fields
    const store = new Store({ ...req.body, owner: req.user._id });
    await store.save();
    res.status(201).json({ success: true, store });
  }
);
export const updateStore = controllerWrapper(
  "updateStore",
  async (req, res) => {
    const { id } = req.params;
    const store = await Store.findById(id);
    if (!store)
      return res
        .status(404)
        .json({ success: false, message: "Store not found" });
    if (
      store.owner.toString() !== req.user._id.toString() &&
      !(await reachesAllStores(req.user))
    )
      return res.status(403).json({
        success: false,
        message: "Access denied - You are not authorized to update this store",
      });
    /*
      A whitelist, because `store.set(req.body)` wrote whatever it was given.

      The ownership check above is real, but it only establishes that this is
      the vendor's own store — and `commission`, `rating`, `totalReviews`,
      `status`, `approved` and `owner` all live on that same document. A vendor
      could set their own commission to zero, their rating to five stars over
      four thousand invented reviews, or hand the store to another account.
      None of those are theirs to decide; the rest of the page is.
    */
    const VENDOR_EDITABLE = [
      "name", "description", "logo", "banner", "slider", "socialLinks",
      "about", "story", "features", "phone", "email", "address",
      "payoutDetails", "workingHours",
    ];
    const fields = (await reachesAllStores(req.user))
      ? Object.keys(req.body)
      : VENDOR_EDITABLE;
    for (const key of fields) {
      if (Object.prototype.hasOwnProperty.call(req.body, key)) {
        store.set(key, req.body[key]);
      }
    }
    await store.save();
    res.status(200).json({ success: true, store });
  }
);
export const deleteStore = controllerWrapper(
  "deleteStore",
  async (req, res) => {
    const { id } = req.params;
    const store = await Store.findById(id)
      .populate("owner")
      .populate("products");
    if (!store)
      return res
        .status(404)
        .json({ success: false, message: "Store not found" });
    if (
      store.owner._id.toString() !== req.user._id.toString() &&
      !(await reachesAllStores(req.user))
    )
      return res.status(403).json({
        success: false,
        message: "Access denied - You are not authorized to delete this store",
      });
    await store.remove();
    res.status(200).json({ success: true, message: "Store deleted" });
  }
);
export const safeDeleteStore = controllerWrapper(
  "safeDeleteStore",
  async (req, res) => {
    const { id } = req.params;
    const { store } = await storeForRequest(req, id);
    if (!store) return res.status(404).json({ message: "Store not found" });
    store.deleted = true;
    await store.save();
    res.json({ success: true, message: "Store soft deleted" });
  }
);

export const restoreStore = controllerWrapper(
  "restoreStore",
  async (req, res) => {
    const { id } = req.params;
    const { store } = await storeForRequest(req, id);
    if (!store) return res.status(404).json({ message: "Store not found" });
    store.deleted = false;
    await store.save();
    res.json({ success: true, message: "Store restored" });
  }
);

// export const updateStoreSlider = controllerWrapper(
//   "updateStoreSlider",
//   async (req, res) => {
//     const { storeId } = req.params;
//     const { slider } = req.body;
//     const store = await Store.findById(storeId);
//     if (!store) return res.status(404).json({ message: "Store not found" });
//     store.slider = slider;
//     await store.save();
//     res.json({ success: true, slider: store.slider });
//   }
// );

// export const deleteStoreSlider = controllerWrapper(
//   "deleteStoreSlider",
//   async (req, res) => {
//     const { storeId } = req.params;
//     const store = await Store.findById(storeId);
//     if (!store) return res.status(404).json({ message: "Store not found" });
//     store.slider = [];
//     await store.save();
//     res.json({ success: true, message: "Slider deleted" });
//   }
// );

// export const addSocialLink = controllerWrapper(
//   "addSocialLink",
//   async (req, res) => {
//     const { storeId } = req.params;
//     const store = await Store.findById(storeId);
//     if (!store) return res.status(404).json({ message: "Store not found" });
//     store.socialLinks.push(req.body);
//     await store.save();
//     res.json({ success: true, socialLinks: store.socialLinks });
//   }
// );

// export const updateSocialLink = controllerWrapper(
//   "updateSocialLink",
//   async (req, res) => {
//     const { storeId, linkId } = req.params;
//     const store = await Store.findById(storeId);
//     if (!store) return res.status(404).json({ message: "Store not found" });
//     const link = store.socialLinks.id(linkId);
//     if (!link)
//       return res.status(404).json({ message: "Social link not found" });
//     Object.assign(link, req.body);
//     await store.save();
//     res.json({ success: true, socialLinks: store.socialLinks });
//   }
// );

// export const deleteSocialLink = controllerWrapper(
//   "deleteSocialLink",
//   async (req, res) => {
//     const { storeId, linkId } = req.params;
//     const store = await Store.findById(storeId);
//     if (!store) return res.status(404).json({ message: "Store not found" });
//     store.socialLinks.id(linkId).remove();
//     await store.save();
//     res.json({ success: true, socialLinks: store.socialLinks });
//   }
// );

export const activateStore = controllerWrapper(
  "activateStore",
  async (req, res) => {
    const { id } = req.params;
    const { store } = await storeForRequest(req, id);
    if (!store) return res.status(404).json({ message: "Store not found" });
    store.isActive = true;
    await store.save();
    res.json({ success: true, message: "Store activated" });
  }
);

export const deactivateStore = controllerWrapper(
  "deactivateStore",
  async (req, res) => {
    const { id } = req.params;
    const { store } = await storeForRequest(req, id);
    if (!store) return res.status(404).json({ message: "Store not found" });
    store.isActive = false;
    await store.save();
    res.json({ success: true, message: "Store deactivated" });
  }
);

// export const addStoreFeature = controllerWrapper(
//   "addStoreFeature",
//   async (req, res) => {
//     const { storeId } = req.params;
//     const store = await Store.findById(storeId);
//     if (!store) return res.status(404).json({ message: "Store not found" });
//     store.features.push(req.body);
//     await store.save();
//     res.json({ success: true, features: store.features });
//   }
// );

// export const updateStoreFeature = controllerWrapper(
//   "updateStoreFeature",
//   async (req, res) => {
//     const { storeId, featureId } = req.params;
//     const store = await Store.findById(storeId);
//     if (!store) return res.status(404).json({ message: "Store not found" });
//     const feature = store.features.id(featureId);
//     if (!feature) return res.status(404).json({ message: "Feature not found" });
//     Object.assign(feature, req.body);
//     await store.save();
//     res.json({ success: true, features: store.features });
//   }
// );

// export const deleteStoreFeature = controllerWrapper(
//   "deleteStoreFeature",
//   async (req, res) => {
//     const { storeId, featureId } = req.params;
//     const store = await Store.findById(storeId);
//     if (!store) return res.status(404).json({ message: "Store not found" });
//     store.features.id(featureId).remove();
//     await store.save();
//     res.json({ success: true, features: store.features });
//   }
// );

// export const addAchievement = controllerWrapper(
//   "addAchievement",
//   async (req, res) => {
//     const { storeId } = req.params;
//     const store = await Store.findById(storeId);
//     if (!store) return res.status(404).json({ message: "Store not found" });
//     store.achievements.push(req.body);
//     await store.save();
//     res.json({ success: true, achievements: store.achievements });
//   }
// );

// export const updateAchievement = controllerWrapper(
//   "updateAchievement",
//   async (req, res) => {
//     const { storeId, achievementId } = req.params;
//     const store = await Store.findById(storeId);
//     if (!store) return res.status(404).json({ message: "Store not found" });
//     const achievement = store.achievements.id(achievementId);
//     if (!achievement)
//       return res.status(404).json({ message: "Achievement not found" });
//     Object.assign(achievement, req.body);
//     await store.save();
//     res.json({ success: true, achievements: store.achievements });
//   }
// );

// export const deleteAchievement = controllerWrapper(
//   "deleteAchievement",
//   async (req, res) => {
//     const { storeId, achievementId } = req.params;
//     const store = await Store.findById(storeId);
//     if (!store) return res.status(404).json({ message: "Store not found" });
//     store.achievements.id(achievementId).remove();
//     await store.save();
//     res.json({ success: true, achievements: store.achievements });
//   }
// );

// todo not implemented yet
export const getStoreDashboard = controllerWrapper(
  "getStoreDashboard",
  async (req, res) => {
    /*
      Scoped, and no longer the whole document.

      This is behind `adminOrStoreRoute`, which admits every approved vendor,
      and it looked up whatever `:id` it was given. So one vendor could read
      another's store record entire — the four files under `documents`, all of
      `payoutDetails` — by putting a competitor's id in the URL. Vendor ids
      travel in ordinary product payloads, so finding one took no effort.

      `storeForRequest` answers with the caller's own store, or with any store
      for platform staff, and treats an id that is not theirs as "not found"
      rather than "not yours".
    */
    const { id } = req.params;
    const { store } = await storeForRequest(req, id);
    if (!store) return res.status(404).json({ message: "Store not found" });
    res.json({ success: true, dashboard: { store } });
  }
);

// todo not implemented yet
export const getStoreStatistics = controllerWrapper(
  "getStoreStatistics",
  async (req, res) => {
    const { id } = req.params;
    let storeFilter = {};
    let productFilter = {};
    let orderFilter = {};

    if (req.user.role === "store") {
      // The `:id` was loaded without asking whose store it was, so a vendor
      // could read any other store's revenue, order counts and top products.
      const { store } = await storeForRequest(req, id);
      if (!store) return res.status(404).json({ message: "Store not found" });

      storeFilter = { _id: store._id };
      productFilter = { store: store._id };
      orderFilter = { store: store._id };
    } else if (req.user.role === "admin" || req.user.role === "super_admin") {
      // For admin, get stats for all stores
      // No filter needed, aggregate all
    } else {
      return res.status(403).json({ message: "Unauthorized" });
    }

    // Get all stores matching the filter
    const stores = await Store.find(storeFilter);
    const storeIds = stores.map((s) => s._id);

    // Update filters for products and orders
    if (req.user.role === "store") {
      productFilter = { store: { $in: storeIds } };
      orderFilter = { store: { $in: storeIds } };
    }

    // Load only the fields the stats below actually read. Previously these
    // three queries pulled every full Order and Product document — including
    // each product's embedded reviews array — into the function's memory. For
    // an admin the filters are empty, so that meant the entire catalogue and
    // order history on every dashboard load, which is slow enough on a cold
    // serverless start to look like the page is hanging.
    const paidOrders = await Order.find({ ...orderFilter, isPaid: true })
      .select("totalPrice")
      .lean();
    const totalRevenue = paidOrders.reduce(
      (acc, order) => acc + (order.totalPrice || 0),
      0
    );

    const allOrders = await Order.find(orderFilter)
      .select("totalPrice isPaid status createdAt orderItems.quantity")
      .lean();
    const totalOrders = allOrders.length;

    const products = await Product.find(productFilter)
      .select(
        "name price stock status isActive deleted approvalStatus reviews.rating reviews.isVisible"
      )
      .lean();
    const totalProducts = products.length;

    // averageRating is a schema virtual, which .lean() strips — compute the
    // same value here from the reviews we already loaded.
    const visibleAverageRating = (product) => {
      const visible = (product.reviews || []).filter(
        (review) => review.isVisible !== false
      );
      if (visible.length === 0) return 0;
      return (
        visible.reduce((acc, review) => acc + review.rating, 0) / visible.length
      );
    };

    // Total users (customers who placed orders)
    const uniqueCustomers = await Order.distinct("user", orderFilter);
    const totalUsers = uniqueCustomers.length;

    // Monthly revenue (current month)
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const monthlyOrders = await Order.find({
      ...orderFilter,
      isPaid: true,
      createdAt: { $gte: startOfMonth },
    })
      .select("totalPrice")
      .lean();
    const monthlyRevenue = monthlyOrders.reduce(
      (acc, order) => acc + order.totalPrice,
      0
    );

    // Top products (by sales)
    const topProducts = await Order.aggregate([
      { $match: orderFilter },
      { $unwind: "$orderItems" },
      {
        $group: {
          _id: "$orderItems.product",
          totalSales: {
            $sum: { $multiply: ["$orderItems.price", "$orderItems.quantity"] },
          },
          totalUnits: { $sum: "$orderItems.quantity" },
        },
      },
      { $sort: { totalSales: -1 } },
      { $limit: 5 },
      {
        $lookup: {
          from: "products",
          localField: "_id",
          foreignField: "_id",
          as: "product",
        },
      },
      { $unwind: "$product" },
      {
        $project: {
          name: "$product.name",
          sales: { $round: ["$totalSales", 2] },
          units: "$totalUnits",
          image: { $arrayElemAt: ["$product.images.url", 0] },
        },
      },
    ]);

    // Top countries (simplified, assuming address has country)
    // For now, placeholder
    const topCountries = [];

    // Best sellers (top stores by revenue, for admin)
    let bestSellers = [];
    if (req.user.role === "admin" || req.user.role === "super_admin") {
      bestSellers = await Order.aggregate([
        { $match: orderFilter },
        {
          $group: {
            _id: "$store",
            totalRevenue: { $sum: "$totalPrice" },
            totalOrders: { $sum: 1 },
          },
        },
        { $sort: { totalRevenue: -1 } },
        { $limit: 5 },
        {
          $lookup: {
            from: "stores",
            localField: "_id",
            foreignField: "_id",
            as: "store",
          },
        },
        { $unwind: "$store" },
        {
          $project: {
            name: "$store.storeName",
            revenue: { $round: ["$totalRevenue", 2] },
            orders: "$totalOrders",
            progress: 100, // placeholder
          },
        },
      ]);
    }

    // Product overview (recent products with basic info)
    const productOverview = products.slice(0, 5).map((p) => ({
      id: p._id,
      name: p.name,
      price: p.price,
      quantity: p.stock || 0,
      status: p.status || "active",
      revenue: 0, // placeholder, would need to calculate
      rating: visibleAverageRating(p),
    }));

    // Active products — live on the storefront (approved, enabled, not deleted)
    const activeProducts = products.filter(
      (p) => p.isActive && !p.deleted && p.approvalStatus === "approved"
    ).length;

    // Pending orders — awaiting the vendor's first action
    const pendingOrders = allOrders.filter((o) => o.status === "pending").length;

    // Review totals across this store's catalogue. Only visible reviews count,
    // matching the product model's averageRating virtual.
    let reviewSum = 0;
    let totalReviews = 0;
    for (const p of products) {
      for (const review of p.reviews || []) {
        if (review.isVisible === false) continue;
        reviewSum += review.rating;
        totalReviews += 1;
      }
    }
    const averageRating = totalReviews > 0 ? reviewSum / totalReviews : 0;

    // Recent orders — newest first, trimmed to what the dashboard card shows.
    const recentOrders = [...allOrders]
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice(0, 5)
      .map((o) => ({
        id: String(o._id),
        itemCount: (o.orderItems || []).reduce(
          (acc, item) => acc + (item.quantity || 0),
          0
        ),
        totalPrice: o.totalPrice,
        status: o.status,
        isPaid: o.isPaid,
        createdAt: o.createdAt,
      }));

    // Sales change (compare with previous period)
    const prevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const prevMonthOrders = await Order.find({
      ...orderFilter,
      isPaid: true,
      createdAt: { $gte: prevMonth, $lt: startOfMonth },
    })
      .select("totalPrice")
      .lean();
    const prevMonthlyRevenue = prevMonthOrders.reduce(
      (acc, order) => acc + order.totalPrice,
      0
    );
    const salesChange =
      prevMonthlyRevenue > 0
        ? (
            ((monthlyRevenue - prevMonthlyRevenue) / prevMonthlyRevenue) *
            100
          ).toFixed(2) + "%"
        : "0%";

    res.json({
      success: true,
      statistics: {
        totalRevenue,
        totalOrders,
        totalUsers,
        totalProducts,
        monthlyRevenue,
        activeProducts,
        pendingOrders,
        averageRating,
        totalReviews,
        recentOrders,
        topProducts,
        topCountries,
        bestSellers,
        productOverview,
        salesChange,
        // Legacy fields
        totalSales: totalRevenue,
        totalIncome: totalRevenue,
        ordersNumber: totalOrders,
        productsNumber: totalProducts,
        paidOrders: paidOrders.length,
        unpaidOrders: allOrders.length - paidOrders.length,
      },
    });
  }
);

export const getAllStoreOrders = controllerWrapper(
  "getAllStoreOrders",
  async (req, res) => {
    /*
      Scoped and paginated, which it was neither.

      `Order.find({ store: id })` on an `:id` nobody checked meant any vendor
      could read every order of any store — customer ids, totals, payment
      results — by asking for the house store. And with no limit, that answer
      was the whole orders collection in one Lambda response.
    */
    const { id } = req.params;
    const { page, limit } = req.query;
    const { store } = await storeForRequest(req, id);
    if (!store)
      return res.status(404).json({ message: "Store not found for this user" });

    const result = await paginateQuery(
      page,
      limit,
      Order.find({ store: store._id }).sort({ createdAt: -1 })
    );
    if (!result.success) return res.status(400).json(result);
    return res.json({ success: true, orders: result.data, ...result });
  }
);

export const getAllStoreComments = controllerWrapper(
  "getAllStoreComments",
  async (req, res) => {
    const { store } = await storeForRequest(req, req.params.id);
    if (!store) return res.status(404).json({ message: "Store not found for this user" });

    const limit = Math.min(Math.max(Math.trunc(Number(req.query.limit)) || 20, 1), 100);
    const page = Math.max(Math.trunc(Number(req.query.page)) || 1, 1);
    const skip = (page - 1) * limit;
    if (!Number.isSafeInteger(skip)) return res.status(400).json({ message: "Invalid page" });

    const comments = await Product.aggregate([
      { $match: { store: store._id, deleted: { $ne: true }, "reviews.0": { $exists: true } } },
      { $unwind: "$reviews" },
      { $match: { "reviews.isVisible": { $ne: false }, "reviews.comment": { $type: "string", $ne: "" } } },
      { $sort: { "reviews.createdAt": -1, "reviews._id": 1 } },
      { $skip: skip },
      { $limit: limit },
      { $project: { _id: "$reviews._id", productId: "$_id", rating: "$reviews.rating",
        comment: "$reviews.comment", createdAt: "$reviews.createdAt" } },
    ]);
    res.json({ success: true, comments, page, limit });
  }
);

export const getAllStoreProducts = controllerWrapper(
  "getAllStoreProducts",
  async (req, res) => {
    // Same two problems as the orders above: any store's products by id, and
    // no limit — the house store holds most of the 13,000-product catalogue,
    // and this returned every one of them with its full description, images
    // and attributes.
    const { id } = req.params;
    const { page, limit } = req.query;
    const { store } = await storeForRequest(req, id);
    if (!store)
      return res.status(404).json({ message: "Store not found for this user" });

    const result = await paginateQuery(
      page,
      limit,
      Product.find({ store: store._id })
        .select("name nameAr slug price salePercentage saleActive stock images isActive approvalStatus createdAt")
        .sort({ createdAt: -1 })
    );
    if (!result.success) return res.status(400).json(result);
    res.json({ success: true, products: result.data, ...result });
  }
);

export const getStoreComments = controllerWrapper(
  "getStoreComments",
  async (req, res) => {
    const { id } = req.params;
    if (id) {
      // get the comments from the store products
      const products = await Product.find({ store: id }).select("_id");
      // const productIds = products.map((p) => p._id);
      const comments = products.map((p) => p.reviews);
      // const comments = await Comment.find({ product: { $in: productIds } });
      return res.json({ success: true, comments });
    }
    const store = await Store.findOne({ owner: req.user._id });
    if (!store)
      return res.status(404).json({ message: "Store not found for this user" });
    const products = await Product.find({ store: store._id }).select("_id");
    // const productIds = products.map((p) => p._id);
    const comments = products.map((p) => p.reviews);

    // const comments = await Comment.find({ product: { $in: productIds } });
    return res.json({ success: true, comments });
    // Assuming you have a Comment model and store reference
    // const comments = await Comment.find({ store: storeId });
    // res.json({ success: true, comments });
  }
);
