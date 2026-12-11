use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{Client as TokenClient, StellarAssetClient},
    Address, Env,
};

struct Fixture {
    env: Env,
    client: KirimanClient<'static>,
    token: Address,
    sender: Address,
    recipient: Address,
}

fn setup() -> Fixture {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = 1_000_000);

    let sender = Address::generate(&env);
    let recipient = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token = env
        .register_stellar_asset_contract_v2(token_admin)
        .address();
    StellarAssetClient::new(&env, &token).mint(&sender, &10_000);

    let contract_id = env.register(Kiriman, ());
    let client = KirimanClient::new(&env, &contract_id);
    Fixture {
        env,
        client,
        token,
        sender,
        recipient,
    }
}

fn balance(f: &Fixture, who: &Address) -> i128 {
    TokenClient::new(&f.env, &f.token).balance(who)
}

fn advance(f: &Fixture, secs: u64) {
    f.env
        .ledger()
        .with_mut(|l| l.timestamp += secs);
}

#[test]
fn full_lifecycle_weekly_kiriman() {
    let f = setup();
    // 100/week for 4 weeks, starting now.
    let id = f.client.create(
        &f.sender,
        &f.recipient,
        &f.token,
        &100,
        &604_800,
        &4,
        &0,
    );
    assert_eq!(id, 0);
    assert_eq!(balance(&f, &f.sender), 9_600);

    // First tranche is claimable immediately at start.
    assert_eq!(f.client.claimable(&id), 100);
    assert_eq!(f.client.claim(&id), 100);
    assert_eq!(balance(&f, &f.recipient), 100);

    // Nothing new until the next week.
    assert_eq!(f.client.claimable(&id), 0);
    assert!(f.client.try_claim(&id).is_err());

    // Skip two weeks: two tranches pile up and claim together.
    advance(&f, 604_800 * 2);
    assert_eq!(f.client.claimable(&id), 200);
    assert_eq!(f.client.claim(&id), 200);

    // Final week.
    advance(&f, 604_800);
    assert_eq!(f.client.claim(&id), 100);
    assert_eq!(balance(&f, &f.recipient), 400);
    assert_eq!(f.client.claimable(&id), 0);
}

#[test]
fn cancel_refunds_only_unreleased() {
    let f = setup();
    let id = f
        .client
        .create(&f.sender, &f.recipient, &f.token, &50, &86_400, &10, &0);
    advance(&f, 86_400 * 2); // 3 tranches released, none claimed
    let refund = f.client.cancel(&id);
    assert_eq!(refund, 350); // 7 unreleased tranches back to sender
    assert_eq!(balance(&f, &f.sender), 10_000 - 150);

    // Released money still belongs to the recipient, even much later.
    advance(&f, 86_400 * 365);
    assert_eq!(f.client.claimable(&id), 150);
    assert_eq!(f.client.claim(&id), 150);
    assert_eq!(balance(&f, &f.recipient), 150);

    // Double cancel is rejected.
    assert!(f.client.try_cancel(&id).is_err());
}

#[test]
fn future_start_releases_nothing_early() {
    let f = setup();
    let start = 1_000_000 + 86_400;
    let id = f
        .client
        .create(&f.sender, &f.recipient, &f.token, &10, &86_400, &3, &start);
    assert_eq!(f.client.claimable(&id), 0);
    advance(&f, 86_400);
    assert_eq!(f.client.claimable(&id), 10);
}

#[test]
fn rejects_invalid_inputs() {
    let f = setup();
    // zero amount
    assert!(f
        .client
        .try_create(&f.sender, &f.recipient, &f.token, &0, &86_400, &3, &0)
        .is_err());
    // zero period
    assert!(f
        .client
        .try_create(&f.sender, &f.recipient, &f.token, &10, &0, &3, &0)
        .is_err());
    // sender == recipient
    assert!(f
        .client
        .try_create(&f.sender, &f.sender, &f.token, &10, &86_400, &3, &0)
        .is_err());
    // unknown id
    assert!(f.client.try_claimable(&99).is_err());
}

#[test]
fn multiple_schedules_are_independent() {
    let f = setup();
    let a = f
        .client
        .create(&f.sender, &f.recipient, &f.token, &10, &100, &2, &0);
    let b = f
        .client
        .create(&f.sender, &f.recipient, &f.token, &7, &100, &3, &0);
    assert_eq!((a, b), (0, 1));
    assert_eq!(f.client.next_id(), 2);
    advance(&f, 100);
    assert_eq!(f.client.claim(&a), 20);
    assert_eq!(f.client.claimable(&b), 14);
}
