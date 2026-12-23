"use client";

import { useState } from "react";
import Header from "@/components/layout/Header";
import SupportDrafts from "@/components/review/SupportDrafts";

/**
 * Replies the support agent wrote overnight, waiting on a person.
 *
 * This lived as a tab on /review until it had somewhere of its own. The two
 * are different jobs: Review asks "do I want this record", which is a yes or
 * a no, while this asks "would I send this", which is a yes, a rewrite, or a
 * no - and the thing being judged is a paragraph, not a field.
 *
 * The page is thin on purpose. Everything about a draft - the reply in full,
 * the question it answers, and the ERP facts underneath it - belongs to
 * components/review/SupportDrafts.tsx, so there is one implementation and
 * not a second copy to keep in step.
 */
export default function SupportAgentPage() {
  const [waiting, setWaiting] = useState(0);

  return (
    <div>
      <Header
        title="Support Agent"
        subtitle={
          waiting > 0
            ? `${waiting} ${waiting === 1 ? "reply" : "replies"} drafted in your voice, waiting on you`
            : "Customer questions it could answer from the ERP, drafted in your own voice"
        }
      />
      <SupportDrafts onCountChange={setWaiting} />
    </div>
  );
}
