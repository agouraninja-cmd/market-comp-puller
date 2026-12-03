# CompNinja in a bank's SBA 7(a) underwriting: what the rules allow

*Research note for the CompNinja team. Prepared 2026-12-03. This is not legal advice. Items marked **[CONFIRM]** are ones the bank's compliance team or a banking lawyer should check before anyone relies on them.*

**How this was researched, and what it could not reach.** This session could not open eCFR, sba.gov, federalreserve.gov or law.cornell.edu directly. The network blocked them. Everything below comes from web-search results that quote or summarize those primary pages, plus a working knowledge of the rules. Every link points to the primary source so a reader can check it. Where only secondary sources (law firms, consultants, lender blogs) were found, the text says so. **The weakest area is the exact appraisal wording in SBA SOP 50 10 8.1**, which took effect 2026-10-01. The secondary sources disagree about it. Read Section 5 with that in mind.

---

## Bottom line

A tool like CompNinja can legitimately sit **inside** a bank's evaluation process. It cannot **be** the appraisal, and on its own it should not be the evaluation. For Live Oak's SBA 7(a) loans, the federal appraisal rule (FDIC 12 CFR Part 323, since Live Oak Banking Company is an FDIC-supervised state nonmember bank) generally does not require an appraisal. Two exemptions in 12 CFR 323.3(a) cover these loans: the transaction is partially guaranteed by a US government agency, and real estate taken "in an abundance of caution" is exempt. Neither exemption, by the rule's own terms, requires an evaluation either. That does not leave the field open. The agencies expect guaranteed loans to meet the **guarantor's** valuation rules, which here means SBA's SOP 50 10. Secondary sources say the SOP requires an appraisal above certain thresholds or for close-relationship deals, and otherwise an evaluation "consistent with the Interagency Appraisal and Evaluation Guidelines" **[CONFIRM against SOP 50 10 8.1]**. So the bar CompNinja has to clear is the 2010 Interagency Guidelines' bar for an *analytical method or technological tool used in an evaluation*. That means the bank must be able to show the tool is reliable for the property type and market, validate it independently against set performance criteria, and have a qualified person who is independent of the loan decision own the value conclusion. Today's measured accuracy is weak for that purpose: about a 35% average miss on 45 sold commercial buildings, and a Low–High range that caught about 54% of sale prices. The honest pitch is narrow. CompNinja is a **screening and triage input**: it gives a direction, a comp set with sources, and a flag for when to escalate to an appraisal. It is not a number that goes into the file as the collateral value. CompNinja should market it that way and back it with a validation pack and a vendor-review pack. The April 2026 model-risk guidance (SR 26-2 / OCC 2026-13), which replaced SR 11-7, and the 2023 third-party guidance, now proposed for replacement, both still put the burden on the bank. The bank will therefore ask CompNinja for the evidence.

---

## 1. The interagency appraisal regulations

**Where they live.** The FDIC's rule is [12 CFR Part 323](https://www.ecfr.gov/current/title-12/chapter-III/subchapter-B/part-323/subpart-A/section-323.3). The OCC's is [12 CFR Part 34, Subpart C](https://www.ecfr.gov/current/title-12/chapter-I/part-34/subpart-C/section-34.43). The Fed's is [12 CFR Part 225, Subpart G](https://www.ecfr.gov/current/title-12/chapter-II/subchapter-A/part-225/subpart-G/section-225.63). The three texts are nearly identical; the citations below use the FDIC numbering. **Live Oak Banking Company is a North Carolina state-chartered bank, not a Fed member, so its primary federal regulator is the FDIC** ([FDIC order](https://www.fdic.gov/resources/supervision-and-examinations/bank-applications/decisions/live-oak-banking-co-willmington-nc.pdf); [call-report profile](https://visbanking.com/call-report/live-oak-banking-company-reports-3650808)). Part 323 is the rule that binds it. The holding company, Live Oak Bancshares, is Fed-supervised. **[CONFIRM the bank's charter and regulator]**

**Which transactions need an appraisal.** Every "federally related transaction" needs an appraisal by a state-certified or state-licensed appraiser, unless it falls under one of the exemptions in §323.3(a). A real-estate-related lending transaction by a regulated bank counts as federally related.

**The exemptions that matter here.** These are from §323.3(a) as currently numbered. The numbering has shifted over the years.

| § | Exemption | Matters for Live Oak SBA? |
|---|---|---|
| (a)(2) | A lien on real estate taken as collateral **"in an abundance of caution"** | Yes, by name |
| (a)(5) | A **business loan of $1,000,000 or less** that is **not dependent on the sale of, or rent from, real estate** as the main source of repayment | Often (owner-occupied operating businesses) |
| (a)(9) | The transaction is **"wholly or partially insured or guaranteed by a United States government agency"** | Yes: the SBA 7(a) guaranty |
| (a)(13) | A **commercial real estate transaction of $500,000 or less** (raised from $250,000 by the [2018 final rule](https://www.federalregister.gov/documents/2018/04/09/2018-06960/real-estate-appraisals), effective April 9, 2018; [FDIC FIL-14-2018](https://www.fdic.gov/news/financial-institution-letters/2018/fil18014.html)) | Sometimes |
| (a)(1) | Residential real estate of $400,000 or less | Only when a home is pledged |

No 2025 or 2026 proposal to change the $500,000 CRE or $1,000,000 business-loan thresholds turned up in searches. A secondary aggregator said the same as of October 2026. **[CONFIRM that no change has been made]**

**When an "evaluation" is still required.** §323.3(b) requires "an appropriate evaluation of real property collateral that is consistent with safe and sound banking practices" for transactions exempted under **(a)(1), (a)(5), (a)(7) [renewals], (a)(13) and (a)(14) [rural residential]**. The list leaves out **(a)(2), abundance of caution**, and **(a)(9), government guaranteed**. In plain words:

- Under the **abundance-of-caution** exemption, the regulation requires *neither* an appraisal *nor* an evaluation. The agencies' [appraisal FAQ](https://www.federalreserve.gov/frrs/guidance/frequently-asked-questions-on-the-appraisal-regulations-and-the-interagency-appraisal-and-evaluation-guidelines.htm) says so directly. It adds that the exemption "generally has limited application" and that the credit should be well supported by cash flow or by collateral other than the real estate. A bank that labels CRE "abundance of caution" while the loan actually leans on that real estate is misusing the exemption. **[CONFIRM: examiners look at whether the label is real]**
- Under the **government-guaranteed** exemption, the regulation also requires no appraisal and no evaluation. But the [Interagency Guidelines](https://www.federalregister.gov/documents/2010/12/10/2010-30913/interagency-appraisal-and-evaluation-guidelines) say the agencies expect such loans to "meet all the underwriting requirements of the Federal insurer or guarantor, including its appraisal requirements." **For a 7(a) loan, SBA's SOP is therefore the real valuation rule** (Section 5).
- If a loan *also* fits a category that does require an evaluation, such as a business loan of $1M or less or CRE of $500k or less, a cautious bank will treat it as needing an evaluation anyway. **[CONFIRM how Live Oak's policy handles overlapping exemptions]**

---

## 2. The Interagency Appraisal and Evaluation Guidelines (2010)

**Status.** These were issued December 2, 2010 and published at 75 FR 77450 on December 10, 2010 ([Federal Register](https://www.federalregister.gov/documents/2010/12/10/2010-30913/interagency-appraisal-and-evaluation-guidelines); [FDIC FIL-82-2010 text](https://www.fdic.gov/sites/default/files/2024-03/fil10082a.pdf); [OCC Bulletin 2010-42](https://www.occ.gov/news-issuances/bulletins/2010/bulletin-2010-42.html); [Fed SR 10-16](https://www.federalreserve.gov/boarddocs/srletters/2010/sr1016.htm)). They have been supplemented by the agencies' [FAQ on appraisals and evaluations](https://www.federalreserve.gov/frrs/guidance/frequently-asked-questions-on-the-appraisal-regulations-and-the-interagency-appraisal-and-evaluation-guidelines.htm) (2018). No revision or rescission through 2026 turned up. **[CONFIRM there have been no 2025–2026 changes]**

**What an evaluation must contain** (Guidelines, "Evaluation Content"). In summary, an evaluation should:
- identify where the property is and describe it, along with its current and projected use;
- give an estimate of market value **in the property's actual physical condition, use and zoning**, as of a stated **effective date**, with any limiting conditions;
- describe how the property's physical condition was confirmed and how much of an inspection was done;
- describe the analysis performed and the supporting information used to reach the value;
- **describe any supplemental information used when an analytical method or technological tool was relied on**;
- identify the preparer and the date;
- be kept in the credit file, or be reproducible.

A method that gives no market value, or not enough analysis to support one, is not acceptable for an evaluation.

**Can an AVM or similar tool be used?** Yes, with conditions. Appendix B ("Evaluation Alternatives") says:
- An institution "should demonstrate that an evaluation alternative, such as an automated valuation model … provides a reliable estimate of the collateral's market value as of a stated effective date **prior to the decision to enter into a transaction**."
- "An institution may not rely solely on the results of an AVM to develop an evaluation unless the resulting evaluation is consistent with safe and sound banking practices and these Guidelines."
- "The result of an AVM, by itself or signed by an appraiser, **is not an appraisal**."
- A tool must not be picked because it gives the highest value, the lowest cost or the fastest turnaround.
- The bank must address how the tool is **selected, used and validated**, and needs staff with the expertise to do that, or a third party to help.

**The bank's duty to validate.** Appendix B says the bank should:
- set up an **independent model validation** process, done by qualified people who are independent of model development and sales (a third party may help);
- set **minimum performance criteria before, and independently of, validation**;
- test the tool's output against actual sale prices *by property type and geography*;
- understand the tool's data sources, coverage and limits;
- have a policy for **when the tool's value is not credible**, in which case the bank gets an appraisal or uses another permissible method.

**Independence.** The person who orders, prepares or reviews an evaluation should be independent of loan production and of the borrower. Smaller banks may use other staff if those people abstain from the credit decision. CompNinja is a vendor with no stake in the loan, which helps. But CompNinja also runs a broker lead funnel (the "Get a free BOV" button and the BOV desk). The bank will ask whether CompNinja earns anything when a particular property or borrower moves forward. **[CONFIRM there is no conflict, in the contract]**

**Where CompNinja fits, and where it does not.**

| Fits | Does not fit |
|---|---|
| Pre-screen: a first look at whether the CRE is worth an appraisal | The appraisal itself, under any label |
| A **supporting input** inside an evaluation that a qualified bank reviewer or evaluation vendor signs, and whose value they own | The sole basis of an evaluation, at today's measured accuracy |
| Comp discovery: a sourced list the reviewer checks and weights | A value for loans where SBA or the regulation requires an appraisal |
| An **escalation trigger**: low confidence, a wide range, or a high LTV at the "Low" value means order an appraisal | Any use that removes the human judgment about physical condition, use and zoning (the tool does not inspect) |
| Portfolio monitoring of existing collateral | Marketing that calls it a "bank evaluation," "compliant evaluation" or "appraisal alternative" |

---

## 3. Model risk management and third-party (vendor) risk

**Model risk: SR 11-7 is gone.** On **April 17, 2026** the Fed, OCC and FDIC issued *Revised Guidance on Model Risk Management*: [Fed SR 26-2](https://www.federalreserve.gov/supervisionreg/srletters/sr2602.htm), [OCC Bulletin 2026-13](https://www.occ.gov/news-issuances/bulletins/2026/bulletin-2026-13.html) and an [FDIC FIL](https://www.fdic.gov/news/financial-institution-letters/2026/agencies-revise-interagency-model-risk-management-guidance). It **supersedes SR 11-7 / OCC 2011-12** and FDIC FIL-22-2017. Before that, [OCC Bulletin 2025-26](https://occ.gov/news-issuances/bulletins/2025/bulletin-2025-26.html) (October 6, 2025) told community banks that annual validation is not required. Secondary summaries of the new guidance (KPMG, EY, Orrick) report the following:
- It is principles-based, "does not set forth enforceable standards," and is proportionate, with risk tiering and an "immaterial" designation.
- The **definition of "model" now requires complexity**. Simple arithmetic and deterministic rule-based calculations fall outside it.
- **Generative and agentic AI are carved out** of scope as "novel and rapidly evolving." A request for information on AI is planned. Banks are still expected to manage the risk.
- **Vendor models are still in scope**, and the bank stays responsible. Validating a proprietary model is hard, but "the principles … remain applicable."

**Why this matters for CompNinja.** CompNinja has two parts. One is an LLM with web search that *finds* comps. The other is deterministic math (percentiles of the comps) that *values* them. A bank might classify the math as "not a model" under the narrower definition, and the LLM part as generative AI, which is outside SR 26-2 but still subject to its general risk management. Either way, the bank will want evidence of how the output performs. **[CONFIRM how Live Oak's model-risk team classifies the tool]**

**Third parties.** The [2023 Interagency Guidance on Third-Party Relationships](https://www.govinfo.gov/content/pkg/FR-2023-06-09/html/2023-12340.htm) (June 6, 2023; [FDIC FIL-29-2023](https://fdic.gov/news/financial-institution-letters/2023/fil23029.html); [Fed SR 23-4](https://www.federalreserve.gov/supervisionreg/srletters/SR2304.htm); OCC 2023-17) is **still in force but proposed for replacement**. On September 11, 2026 the agencies and NCUA proposed less prescriptive guidance ([Federal Register](https://www.federalregister.gov/documents/2026/09/15/2026-18859/proposed-third-party-risk-management-guidance); [Fed release](https://www.federalreserve.gov/newsevents/pressreleases/bcreg20260911a.htm)). Comments closed November 16, 2026, and no final version had been issued as of this date. Under either version, the bank does due diligence scaled to risk over the life of the relationship: planning, due diligence, contract, monitoring and exit. Small banks may rely on independent certifications such as SOC reports.

**What a bank will ask a vendor like CompNinja for**:
- **Model documentation**: the method, data sources, how comps are found, filtered ("comp fit") and weighted, how Low/Likely/High and the confidence grade are computed, known limits, and change management (model or provider changes such as `SEARCH_PROVIDER` or `MODEL`).
- **Validation data**: the backtest set, error by property type, size and market, how often the range catches the price, and results by confidence grade. A **reproducible report** matters too, since LLM search is not deterministic. Every report needs a stable ID, a timestamp, the comps used, links to sources and the math, so an examiner can rebuild the number later.
- **Vendor due diligence**: company information, financial condition, insurance (E&O and cyber), key-person risk, subcontractors (**Anthropic or Google as model providers, Supabase, Render, Google Maps, Census**), and the business-continuity and exit plan.
- **Data security**: SOC 2 Type II (or a roadmap and bridge letter), encryption, access control, incident notice, data retention and deletion, and where data is stored.
- **For the MCP connection specifically**: authentication, scopes, logging, rate limits, and what the bank's Claude can request and receive. Both CompNinja *and* the AI provider on the bank's side are third parties to assess.

---

## 4. The 2024 AVM quality-control rule: residential only

The interagency final rule *Quality Control Standards for Automated Valuation Models* was published August 7, 2024 and is **effective October 1, 2025** ([Federal Register 2024-16197](https://www.federalregister.gov/documents/2024/08/07/2024-16197/quality-control-standards-for-automated-valuation-models); [CFPB fast facts](https://files.consumerfinance.gov/f/documents/cfpb_avm-final-rule-fast-facts_2024-07.pdf)). It applies to AVMs used by mortgage originators and secondary-market issuers to value **"a mortgage secured by a consumer's principal dwelling."** **It does not reach commercial real estate or business loans secured by CRE.** One edge case: if a 7(a) loan were secured by a guarantor's *home*, the rule could become relevant. CompNinja is not built or marketed for homes. **[CONFIRM that the delayed effective date was not changed again]**

---

## 5. SBA 7(a): SOP 50 10 and valuation

**Which version is in force.** SOP 50 10 8 took effect **June 1, 2025**. **SOP 50 10 8.1** was issued August 14, 2026 (Information Notice 5000-880695) and applies to applications that receive an SBA loan number **on or after October 1, 2026**. Applications numbered earlier stay on 8.0 ([SBA notice](https://www.sba.gov/document/information-notice-5000-880695-issuance-sop-50-10-81); [SOP 50 10 page](https://www.sba.gov/document/sop-50-10-lender-development-company-loan-programs); [Coleman Report](https://colemanreport.com/this-just-in-sba-releases-sop-50-10-8-1-effective-october-1-2026/)). **The SOP text itself could not be read in this session.**

**Real-estate appraisal rules, as secondary sources report them. They disagree. [CONFIRM all of this against the SOP 50 10 8.1 PDF]**
- **7(a) Small and SBA Express:** an appraisal of commercial real estate is required only for **close-relationship** transactions (for example, the seller is an existing owner or a relative) or when the lender or SBA judges one necessary. Otherwise the lender must get **"an appropriate evaluation … consistent with safe and sound banking practices"** under the Interagency Guidelines. An evaluation need not follow USPAP or be done by a licensed appraiser. ([SOP 50 10 7.1 text](https://www.partneresi.com/wp-content/uploads/2023/10/SBA-SOP-50-10-7.1-Effective-11.15.23.pdf); [Boxwood summary](https://www.boxwoodmeans.com/download-paper/boxwood-sba-sop-loan-summary-evals-appraisals/); [annotated 8 vs 8.1 comparison](https://cdn.prod.website-files.com/6a46532a94232c896d64de0a/6aaffd0cf64ef41e62638761_PCA-SOP-50-10-8-1-Annotated-Comparison.pdf)). **This is the single most important line for CompNinja.** If it still holds in 8.1, Live Oak's small-loan team needs an *Interagency-Guidelines evaluation* on CRE collateral. That is exactly the role where a validated tool can *support* a qualified evaluator.
- **Standard 7(a):** some sources say an appraisal by a state-licensed or certified appraiser is required when the CRE's estimated value exceeds **$500,000**. Others say an appraisal is required for any CRE acquired, refinanced or improved with loan proceeds, with a **state-certified** appraiser above **$1,000,000**. These cannot both be right.
- Reported details: an appraisal must be USPAP-compliant, dated within 12 months, and **include a liquidation value** for 7(a). SBA sets no specific appraisal rule for non-commercial real estate (such as a home) or for real estate securing a personal guaranty.
- **7(a) Small loan size:** reported as **$350,000** under SOP 50 10 8 (down from $500,000). **[CONFIRM]**

**Collateral.** Under SOP 50 10 8, lenders need not take collateral on loans of **$50,000 or less**. Above that amount, small loans follow the lender's **written collateral policy for similar non-SBA loans**. Larger loans must be secured to the maximum extent possible ([CRS, April 2025](https://www.everycrsreport.com/reports/IN12549.html); secondary). This is probably where Live Oak's "abundance of caution" CRE liens come from. **[CONFIRM]**

**Environmental.** SBA's environmental policy applies to commercial real estate taken as collateral, whatever the lien priority. It is tiered: Environmental Questionnaire, then Records Search with Risk Assessment, Transaction Screen, Phase I and Phase II. High-risk NAICS uses (gas stations, dry cleaners and so on) start at a Phase I. Reports must be dated **within one year** of the SBA loan number. Under SOP 50 10 8, failing to comply "may result in a denial of SBA's guaranty" ([Procedural Notice 5000-866054](https://www.sba.gov/document/procedural-notice-5000-866054-sba-procedural-notice-5000-866054)). **CompNinja does none of this, and must not imply it does.** A value without an environmental screen is not a usable collateral conclusion for SBA.

**Business valuation.** This is separate from the real estate. It applies to change-of-ownership loans. Under 8.1, sources say the old $250,000 carve-out for lender-prepared valuations is gone. An independent "Qualified Source" valuation is required above a reported **$350,000** purchase price or for close-relationship sales, and a quality-of-earnings report is now required on larger acquisitions ([409.ai](https://www.409.ai/articles/sba-sop-50-10-8-1-business-valuation-change-of-ownership); [CLA](https://www.claconnect.com/en/resources/blogs/private-equity/the-sba-now-requires-a-quality-of-earnings-on-larger-acquisition-loans)). **[CONFIRM]** CompNinja values buildings, not businesses, and should say so.

---

## 6. Where the accuracy numbers leave CompNinja

Measured on comps only, across 45 sold commercial buildings:
- the average miss is about 35%;
- estimates graded **Higher** have a median miss of 18%, and estimates graded **Low** have a median miss of 34%;
- the Low–High range caught about 54% of sale prices.

That record supports **triage**: "is this collateral roughly what the borrower says, and should we escalate?" It does not support "this is the collateral value," which an evaluator would need to be able to defend. Three practical consequences:
1. **Turn the confidence grade into an escalation rule.** For example, a Low grade, or an LTV above policy at the *Low* value, triggers an appraisal. Let the bank set the cutoffs.
2. **Quote only the comps-only accuracy.** A sale of the building itself shown inside a report is an echo of the answer, not evidence of accuracy. Disclose the sample size (n = 45) and say the figures are not yet broken out by property type or market.
3. **Calibrate the range.** A band labeled "middle 70% of comps" that catches 54% of prices invites a validator's finding. Either rename it or calibrate it to its stated coverage.

---

## What CompNinja should say / never say

**Say**
- "An automated estimate built from public comparable-sale data. Not an appraisal and not a bank evaluation."
- "Designed to *support* a lender's own evaluation process and to help decide when to order an appraisal."
- "The lender remains responsible for its valuation, its evaluation policy and for validating any tool it uses."
- "Measured accuracy on [n] sold commercial buildings: [comps-only figures], dated [date]. Results vary by property type and market." Publish the methodology.
- "Each report is timestamped, lists every comp with its source, and can be reproduced from its report ID."
- "Does not inspect the property and does not assess environmental, zoning or physical condition."
- "Values real estate only, not a business or its goodwill."

**Never say**
- "Appraisal," "appraisal alternative," "appraisal waiver," "replaces an appraisal," "USPAP."
- "Compliant evaluation," "meets the Interagency Guidelines," "FIRREA-compliant," "SBA-approved," "SBA-compliant," "examiner-approved." Only the bank can make its evaluation compliant.
- "Validated" or "bank-grade" unless an independent validation report exists and is current.
- "Verified value." The Verified badge means a broker vouched for a *comp*, not that the *value* is verified.
- Any accuracy figure that includes the subject building's own sale. Any accuracy figure with no date or no sample size.
- "Live Oak uses CompNinja," or the bank's name or logo, without written permission.
- Anything implying CompNinja or the owner is a licensed appraiser or broker.

**In the product, for bank users**
- Put a fixed disclaimer on every report and every MCP response: estimate only, not an appraisal or evaluation, with the as-of date and report ID.
- Make the **Collateral Check** read as "LTV at estimate," and lead with the Low-value LTV.
- In the bank workspace, turn off the lead funnels (the "Get a free BOV" button and the BOV desk). A borrower's address should never start broker outreach.
- Keep bank queries out of the public corpus, search-demand data, the shared cache and marketing.

---

## Documents to prepare for a bank

- [ ] **Product and use statement**: intended use (screening and evaluation support), uses it is not for, property types and markets covered, limits.
- [ ] **Methodology / model document**: comp search (LLM plus web search: which providers and models), comp filtering ("comp fit"), source-confidence badges, valuation math (Low/Likely/High), the confidence grade, the own-sale logic and how to switch it off, the Collateral Check math.
- [ ] **Performance and validation pack**: the backtest dataset definition, results by property type, size, market and confidence grade, range coverage, comps-only figures, sample-size caveats, and a repeatable test the bank can rerun on its own closed loans. Then an **independent third-party validation** once the data supports it.
- [ ] **Change-management log**: model and provider changes (dated), versioned methodology, notice to clients before material changes. The devlog is a start.
- [ ] **Reproducibility statement**: report ID, frozen snapshot, retention period, how an examiner can retrieve it.
- [ ] **Information security**: SOC 2 Type II report (or a readiness assessment, plus target date and bridge letter), security policies, pen-test summary, encryption, access control, incident-response plan and notice timelines.
- [ ] **Data handling and privacy**: data flow diagram (including the MCP path and the AI provider), what is stored and for how long, a no-resale / no-training / no-lead-generation commitment for bank data, data location, deletion on exit.
- [ ] **Subcontractor (fourth-party) list**: model providers (Anthropic and Google), hosting (Render), database (Supabase), mapping (Google Maps, Census), email (Resend), each with its purpose and data shared.
- [ ] **MCP integration spec**: authentication, scopes, rate limits, logging, error behavior, the output schema with its disclaimer fields, versioning.
- [ ] **Business continuity and exit plan**: uptime target, what happens to reports if CompNinja shuts down, data export.
- [ ] **Corporate**: entity documents, insurance certificates (E&O and cyber), financial statements or runway letter, key personnel, conflict-of-interest statement (covering the broker lead business).
- [ ] **Contract templates**: an MSA with an SLA, audit rights, regulator access, confidentiality, data-breach notice, and limits of liability. Expect the bank's paper.
- [ ] **Marketing and claims review**: every claim on the site that a bank will see, checked against the say / never-say list above.

---

## Open questions for a lawyer (and for Live Oak's compliance team)

1. **SOP 50 10 8.1 appraisal text.** What exactly is the trigger for 7(a) Small and Express, and for standard 7(a)? Is it $500,000, $1,000,000, close-relationship only, or any CRE financed with proceeds? Does the "evaluation consistent with the Interagency Guidelines" language survive in 8.1?
2. **Overlapping exemptions.** When a 7(a) loan fits both (a)(9) or (a)(2), which need no evaluation, and (a)(5) or (a)(13), which do, what does Live Oak's policy require, and how do FDIC examiners read it?
3. **Abundance of caution.** Is the label defensible on these loans, given SBA's collateral rules and the FAQ's warning that the exemption has "limited application"?
4. **State appraisal and broker licensing.** Does any state treat a paid, property-specific value estimate given by an unlicensed person as unlicensed appraisal practice or a regulated broker price opinion? This matters especially for the Verified/broker angle and the BOV builder.
5. **Model classification.** Under SR 26-2 / OCC 2026-13, is CompNinja a "model," a generative-AI tool outside the guidance's scope, or both? What validation does the bank expect as a result?
6. **Data protection.** Do borrower or guarantor addresses and loan amounts sent over MCP count as nonpublic personal information under GLBA (guarantors are individuals)? What do the contract and the security program need to say about it?
7. **Third-party guidance in transition.** Which TPRM standard will the bank apply, the 2023 guidance or the proposed 2026 one if it is finalized? Does that change the due-diligence package?
8. **Liability.** What disclaimers and limits of liability hold up if a bank, the SBA (on a guaranty denial) or a borrower relies on a CompNinja figure?
9. **SBA guaranty risk.** Could SBA cite reliance on an automated tool in an evaluation as a lender deficiency when it reviews a defaulted loan's guaranty purchase?
10. **Marketing.** Before any public mention of a bank customer or "SBA lender" use, does it need the bank's written consent, and does any SBA rule restrict it?
