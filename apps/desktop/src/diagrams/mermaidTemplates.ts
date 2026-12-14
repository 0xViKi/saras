/** Starting points for new Mermaid diagrams. Each is valid Mermaid. */
export interface MermaidTemplate {
  id: string;
  label: string;
  source: string;
}

export const MERMAID_TEMPLATES: MermaidTemplate[] = [
  {
    id: "flowchart",
    label: "Flowchart",
    source: `flowchart TD
    start([Start]) --> input[/Read input/]
    input --> valid{Valid?}
    valid -- Yes --> process[Process the request]
    valid -- No --> error[Show an error]
    error --> input
    process --> done([Done])
`,
  },
  {
    id: "sequence",
    label: "Sequence diagram",
    source: `sequenceDiagram
    autonumber
    actor User
    participant App
    participant API
    participant DB as Database
    User->>App: Submit form
    App->>API: POST /orders
    API->>DB: INSERT order
    DB-->>API: order id
    API-->>App: 201 Created
    App-->>User: Show confirmation
`,
  },
  {
    id: "class",
    label: "Class diagram",
    source: `classDiagram
    class Order {
      +String id
      +Date created
      +total() Money
    }
    class LineItem {
      +int quantity
      +Money price
    }
    class Customer {
      +String name
      +String email
    }
    Customer "1" --> "*" Order : places
    Order "1" *-- "1..*" LineItem : contains
`,
  },
  {
    id: "state",
    label: "State diagram",
    source: `stateDiagram-v2
    [*] --> Draft
    Draft --> Review : submit
    Review --> Draft : request changes
    Review --> Approved : approve
    Approved --> Published : publish
    Published --> [*]
`,
  },
  {
    id: "er",
    label: "Entity relationship diagram",
    source: `erDiagram
    CUSTOMER ||--o{ ORDER : places
    ORDER ||--|{ LINE_ITEM : contains
    PRODUCT ||--o{ LINE_ITEM : "ordered in"
    CUSTOMER {
      string id PK
      string name
      string email
    }
    ORDER {
      string id PK
      string customer_id FK
      date created
    }
    LINE_ITEM {
      string order_id FK
      string product_id FK
      int quantity
    }
    PRODUCT {
      string id PK
      string name
      decimal price
    }
`,
  },
  {
    id: "gantt",
    label: "Gantt chart",
    source: `gantt
    title Release plan
    dateFormat YYYY-MM-DD
    section Design
      Requirements     :done,    req, 2026-01-05, 5d
      Architecture     :active,  arch, after req, 4d
    section Build
      Implementation   :         impl, after arch, 10d
      Tests            :         test, after impl, 5d
    section Release
      Release          :milestone, after test, 0d
`,
  },
  {
    id: "journey",
    label: "User journey",
    source: `journey
    title Buying a product
    section Discover
      Search for the product: 4: Customer
      Read reviews: 3: Customer
    section Purchase
      Add to cart: 5: Customer
      Pay: 2: Customer, Payment provider
    section After
      Receive the order: 4: Customer, Courier
`,
  },
  {
    id: "mindmap",
    label: "Mind map",
    source: `mindmap
  root((Project))
    Goals
      Faster releases
      Fewer incidents
    Risks
      Scope
      Staffing
    Work
      Design
      Build
      Test
`,
  },
];
