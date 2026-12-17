# Learn Anything Pedagogy and Learning-Science References

[简体中文](learn-anything-pedagogy-references.md) | **English**

This page indexes the 30 books, research papers, classic learning theories, and algorithmic foundations that inform **Learn Anything** ([tutor guide](../../packages/learn-anything/README.en.md) · [pedagogy prompt](../../packages/learn-anything/prompts/pedagogy.md) · [interaction design](../DESIGN.en.md) · [architecture](../TECHNICAL_DESIGN.en.md)), ranked by relevance and structural impact across four tiers.

---

## Tier 1: Core Foundations (Items 1–10 — Architecture, Pedagogy & Interaction Paradigm)

| Rank | Book / Paper / Theory | Author(s) / Key Figures | Core Idea | Application in Learn Anything |
|---:|---|---|---|---|
| 1 | ***Understanding by Design*** (UbD) | Grant Wiggins, Jay McTighe | Backward design (start from target capability and authentic evidence, then sequence learning); six facets of understanding | `capstone` tasks, `criteria` verification standards, and course-map planning |
| 2 | ***Peak*** | Anders Ericsson, Robert Pool | Mental representations, targeted deliberate practice, and immediate feedback | Subject-matched action choices (procedural, conceptual, reading, craft) and focused bottleneck drills |
| 3 | ***Flow*** + **Self-Determination Theory (SDT)** | Mihaly Csikszentmihalyi; Edward Deci, Richard Ryan | Intrinsic world feedback, differentiation plus integration/harvest, and autonomy / competence / relatedness | Replacing rigid quiz-ladder grinding and examiner posture with genuine problem solving and learner-paced control |
| 4 | ***Make It Stick*** + **Desirable Difficulties / New Theory of Disuse** + **Testing Effect** | Peter Brown, Henry Roediger, Mark McDaniel; Robert & Elizabeth Bjork; Jeffrey Karpicke | Active retrieval, spacing, domain-local interleaving, generation, and retrieval strength vs. storage strength | FSRS spaced scheduling, decoupling `recall` from capability level, and 30-second interleaved warm-ups |
| 5 | **Cognitive Load Theory** + ***Why Don't Students Like School?*** | John Sweller, Slava Kalyuga, Nelson Cowan; Daniel T. Willingham | Working memory limits (`4 ± 1`), worked-example effect, expertise reversal effect, "memory is the residue of thought," information gaps | Focusing one turn on one step, minimal worked examples for novices vs. direct deep challenges for experienced learners |
| 6 | ***How to Solve It*** + **Zone of Proximal Development (ZPD) & Scaffolding/Fading** + **Cognitive Apprenticeship** | George Pólya; Lev Vygotsky; Wood, Bruner & Ross; Collins, Brown & Newman | Four-step heuristic questioning; modeling → faded examples → progressive fading of support | Tiered heuristic nudges and four-level `assistance` tracking (`none` / `hint` / `partial` / `demo`) |
| 7 | **1-on-1 Human/AI Tutoring Research & the ICAP Framework** (*The 2 Sigma Problem* / *Relative Effectiveness of Tutoring* / *ICAP Framework*) | Benjamin Bloom (1984); Kurt VanLehn (2011); Michelene Chi & Ruth Wylie (2014) | Power of step-level human tutoring; engagement hierarchy: `Interactive > Constructive > Active > Passive` | Primary evaluation lens for single-tutor dialogue quality and real-learner testing |
| 8 | ***Necessary Conditions of Learning*** (**Variation Theory**) | Ference Marton (2015) | Learners discern critical features only when one dimension varies against an invariant background (contrast, separation, generalization, fusion) | Single-variable counterexamples (such as SQL guest `NULL` and empty-table edge cases) and `learn_visual(compare)` |
| 9 | ***Mindstorms*** (Constructionism) + ***Explorable Explanations*** / ***Learnable Programming*** | Seymour Papert (1980); Bret Victor (2011–2012) | Building and debugging real artifacts; making hidden internal state visible and manipulable | Native DSH `bash`/`pwsh` sandbox experimentation, `present` previews, and interactive `learn_visual(simulate)` widgets |
| 10 | ***What Video Games Have to Teach Us About Learning and Literacy*** + ***A Theory of Fun*** + **Zeigarnik Effect / *Tiny Habits*** | James Paul Gee; Raph Koster; Bluma Zeigarnik; BJ Fogg | Safe sandboxes, simplified fish-tank worlds, just-in-time & on-demand information, pattern-mastery fun, and open-loop hooks with low-friction restarts | Anti-drill UX flow and the top-of-map `resume` card (open question, artifact path, and one-click continuation) |

---

## Tier 2: Key Mechanism Support (Items 11–18 — Assessment, Prior Models, Conceptual Change & Transfer)

| Rank | Book / Paper / Theory | Author(s) / Key Figures | Core Idea | Application in Learn Anything |
|---:|---|---|---|---|
| 11 | ***Embedded Formative Assessment*** + **Knowledge Tracing** | Dylan Wiliam; Albert Corbett, John Anderson | Embedding evidence gathering silently inside real work and continuously tracking latent skill state | Reality-mirror feedback via sandbox output and the decoupled evidence model (`capability` / `evidence` / `recall` / `statusSource`) |
| 12 | ***How People Learn*** + ***How Learning Works*** | John Bransford et al.; Susan Ambrose et al. | Prior knowledge (including misconceptions), organized expert knowledge structures, and metacognitive calibration | Dynamic `learner` profile (`background` / `style` / `strengths` / `watchouts`) |
| 13 | **Productive Failure** + ***The ABCs of How We Learn*** / ***A Time for Telling*** | Manu Kapur; Daniel Schwartz, Jessica Tsang, Kristen Blair | Bounded exploration before contrasting instruction; conditional applicability of 26 learning strategies | Defining when to let learners conjecture first vs. when to open with a minimal worked example |
| 14 | **Conceptual Change Theory** + ***Peer Instruction*** | Posner, Strike, Hewson & Gertzog (1982); Eric Mazur | Replacing entrenched misconceptions requires dissatisfaction plus an intelligible, plausible, and **fruitful** new model | Ensuring every counterexample is followed by letting the learner solve a real case with the better model |
| 15 | ***The Power of Feedback*** | John Hattie & Helen Timperley (2007) | Separating task, process, self-regulation, and self-level feedback (showing self-level praise/blame is least effective) | Eliminating ego-threatening verdicts ("wrong!" / "great job!") in favor of concrete task/process discrepancies |
| 16 | ***Ultralearning*** | Scott Young | Directness (practicing the real thing) paired with focused drills for isolated bottlenecks | Starting directly in real workspace tasks, drilling a sticky micro-skill briefly when exposed, then returning immediately |
| 17 | **Self-Explanation Effect** + **Socratic Elenchus** | Michelene Chi et al.; Socrates | Prompting learners to articulate causal reasons and using counterexamples to expose contradictions | Tutor probing habits and learner-authored core intuitions and pitfalls in `learn_note` |
| 18 | **Near & Far Transfer (*Hugging & Bridging*)** + ***Situated Learning*** | David Perkins & Gavriel Salomon; Jean Lave & Etienne Wenger | Distinguishing automated near transfer from abstracted far transfer; legitimate peripheral participation toward independence | Separating `transfer` in genuinely new contexts and spaced independent recall before marking capability verified |

---

## Tier 3: Domain & Experience Polish (Items 19–25 — Canvases, Subject Modes & Pacing)

| Rank | Book / Theory | Author(s) / Key Figures | Core Idea | Application in Learn Anything |
|---:|---|---|---|---|
| 19 | ***Multimedia Learning*** + **Dual Coding Theory** | Richard Mayer; Allan Paivio | Coordinating verbal and visual channels while removing extraneous UI clutter | Focusing inline visual tools on `simulate` and `compare` (`concepts` + 2–4 column `side_by_side`) with lightweight quiz cards on demand |
| 20 | ***How to Read a Book*** | Mortimer Adler, Charles Van Doren | Active reading, analytical reading (argument anatomy), and syntopical reading | Reading/interpretation workflow: `ingest_material` / `material_search` / `material_read` block citations + 3-column argument dissection |
| 21 | ***The Reflective Practitioner*** | Donald Schön (1983) | Reflection-in-action, professional judgment, and trade-offs under constraints | Craft/judgment workflow: side-by-side sample comparison, editing real drafts in the workspace, and weighing constraints |
| 22 | ***The Art of Learning*** | Josh Waitzkin | Stress–recovery oscillation ("making smaller circles") and deep internalization | Balancing challenge stretches with consolidation and clean stopping points instead of endless fatigue loops |
| 23 | ***A Mind for Numbers*** | Barbara Oakley | Chunking and coordinating focused mode with diffuse consolidation | Single-topic focused schema building paired with cross-day spaced consolidation |
| 24 | ***Mindset*** | Carol Dweck | Growth mindset, productive failure attribution, and low identity threat | Calm visual language, non-punitive feedback, and separating learner self-marking (`statusSource: 'learner'`) from objective verification |
| 25 | ***Small Teaching*** | James Lang | Low-friction, high-frequency micro-interventions (predicting, retrieving, connecting) | Unobtrusive due-review entry near the composer and 30-second contextual recall warm-ups |

---

## Tier 4: Calibration, Engineering Base & Handbooks (Items 26–30)

| Rank | Source / Book / Tool | Author(s) / Origin | Role in Learn Anything |
|---:|---|---|---|
| 26 | **Progressive Model Building** (*Jiangou* methodology) | Earlier Learn Anything methodology | **Distilled essence without rigidity**: kept unseen-context generalization and single-variable counterexamples; dropped forced 3-sentence forms and rigid streak locks in favor of natural dialogue and artifact evidence |
| 27 | **Bloom's Taxonomy** & **Mastery Learning** | Benjamin Bloom et al. | **Used as an alignment audit**: never as a linear unlock ladder, but to check whether practice actions match real goals; keeps objective verification while removing exam-style gatekeeping |
| 28 | ***Thinking, Fast and Slow*** | Daniel Kahneman | Reminder of fluency illusions and overconfidence bias, and a metaphor for optional fast-reflection decision helpers (explicitly not conflated with working/long-term memory biology) |
| 29 | ***The Cambridge Handbook of the Learning Sciences*** | R. Keith Sawyer (Ed.) | Comprehensive reference used to cross-check boundary conditions and avoid over-extrapolating single heuristics |
| 30 | **FSRS Algorithm** (`ts-fsrs`) | Open Spaced Repetition | Open-source spaced repetition scheduler used inside `learn_review`, decoupled from capability level and driven by spaced recall outcomes (`recall`) |

---

## Quick Lookup by Development Focus

- **Tutor prompts & conversational flow**: `#3 Flow / SDT`, `#6 Pólya / Scaffolding`, `#7 ICAP / Tutoring`, `#15 The Power of Feedback`
- **Counterexample scenarios & `learn_visual` canvases**: `#8 Variation Theory`, `#9 Papert / Bret Victor`, `#14 Conceptual Change`, `#19 Multimedia Learning`
- **Evidence model, FSRS & cross-day retention**: `#4 Make It Stick / Bjork`, `#10 Gee / Zeigarnik`, `#11 Embedded Formative Assessment`, `#30 FSRS`
- **Four subject workflows (procedural, conceptual, reading, craft)**: `#1 UbD`, `#2 Peak`, `#20 How to Read a Book`, `#21 The Reflective Practitioner`
