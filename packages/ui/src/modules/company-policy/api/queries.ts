import { useQuery } from "@tanstack/react-query";

import { trpc } from "../../../trpc.js";

export function useCompanyPolicy() {
  return useQuery({
    ...trpc.companyPolicy.get.queryOptions(),
    meta: { errorToast: "Couldn't load the company security policy" },
  });
}
