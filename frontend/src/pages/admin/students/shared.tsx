import React from "react";

/**
 * The pieces every page of the student module uses.
 *
 * They deliberately look like the rest of the dashboard — white cards on grey,
 * the yellow primary button, the same table chrome — rather than carrying the
 * storefront section's own identity inland. The student area is its own
 * product to a student; to an operator it is one more thing to run, and a
 * screen that looks unlike every other screen is one more thing to learn.
 */

export const Field: React.FC<{ label: string; hint?: string; children: React.ReactNode }> = ({
  label,
  hint,
  children,
}) => (
  <label className="block mb-4">
    <span className="block text-sm font-medium text-gray-700 mb-1">{label}</span>
    {children}
    {hint && <span className="block text-xs text-gray-500 mt-1">{hint}</span>}
  </label>
);

export const Card: React.FC<{
  title?: string;
  description?: string;
  children: React.ReactNode;
}> = ({ title, description, children }) => (
  <section className="bg-white p-6 rounded-lg shadow-sm border">
    {title && <h2 className="text-lg font-semibold text-[#333333]">{title}</h2>}
    {description && <p className="text-sm text-gray-500 mt-0.5 mb-4">{description}</p>}
    {children}
  </section>
);

/** The page title block, so every page in the module opens the same way. */
export const PageHead: React.FC<{
  title: string;
  description?: string;
  children?: React.ReactNode;
}> = ({ title, description, children }) => (
  <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3">
    <div>
      <h1 className="text-xl sm:text-2xl font-bold text-[#333333]">{title}</h1>
      {description && <p className="text-[#9E9E9E] max-w-2xl">{description}</p>}
    </div>
    {children && <div className="flex gap-2 w-full sm:w-auto">{children}</div>}
  </div>
);

/** A figure card, the same one the catalogue pages use. */
export const StatCard: React.FC<{
  label: string;
  value: React.ReactNode;
  tone?: string;
  icon?: string;
}> = ({ label, value, tone = "text-gray-900", icon = "•" }) => (
  <div className="bg-white p-6 rounded-lg shadow-sm border h-full">
    <div className="flex items-center justify-between">
      <div>
        <p className="text-sm text-gray-600">{label}</p>
        <p className={`text-2xl font-bold ${tone}`}>{value}</p>
      </div>
      <div className="bg-gray-100 p-3 rounded-full">
        <span className="text-2xl">{icon}</span>
      </div>
    </div>
  </div>
);
