package reconciler

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	apiv1 "github.com/dam-agents/dam/packages/controller/api/v1"
	"github.com/dam-agents/dam/packages/controller/pkg/config"
)

// TEST_OVERVIEW: the experimental MCP policy enforcement on the gateway. An agent with mcpPolicyEnforcement, on an install that names an MCP policy service, gets a second ext_authz on every credentialed chain that is not a model-provider chain. It sends the whole body to that service after the platform's own check and before credential injection. Off, or with no service named, the gateway renders exactly what it rendered before.

const mcpPolicyFilterName = "platform.mcp_policy.ext_authz"

func mcpPolicyCfg(host string) *config.Config {
	cfg := *bootstrapTestCfg
	cfg.McpPolicyHost = host
	cfg.McpPolicyPort = 9191
	cfg.McpPolicyTimeout = 10
	cfg.McpPolicyChecks = []string{"aiac", "dg"}
	return &cfg
}

func renderMcpPolicy(t *testing.T, cfg *config.Config, choices gatewayChoices, secrets ...corev1.Secret) map[string]any {
	t.Helper()
	owner := metav1.OwnerReference{APIVersion: "v1", Kind: "ConfigMap", Name: "owner", UID: "uid"}
	cm, err := BuildEnvoyBootstrapConfigMap("inst-1", "", cfg, owner, secrets, nil, choices)
	require.NoError(t, err)
	return mustParseBootstrap(t, cm.Data["envoy.yaml"])
}

func filterNamesForHost(t *testing.T, doc map[string]any, host string) []string {
	t.Helper()
	var names []string
	for _, f := range httpFiltersForHost(t, doc, host) {
		names = append(names, f["name"].(string))
	}
	return names
}

func clusterNames(doc map[string]any) []string {
	var names []string
	for _, c := range doc["static_resources"].(map[string]any)["clusters"].([]any) {
		names = append(names, c.(map[string]any)["name"].(string))
	}
	return names
}

func indexOf(names []string, want string) int {
	for i, n := range names {
		if n == want {
			return i
		}
	}
	return -1
}

// TEST_SCENARIO: with the check on, a credentialed non-model chain (the GitHub one stands in for an MCP server's) runs the policy filter after the platform's ext_authz and before the credential injector, with the whole body as bytes, failing closed; the policy service gets a cluster of its own.
func TestMcpPolicyEnforcement_CredentialedChainSendsBodyToThePolicyService(t *testing.T) {
	doc := renderMcpPolicy(t, mcpPolicyCfg("policy.sentry-dam.svc.cluster.local"), gatewayChoices{McpPolicyEnforcement: true}, githubSecret())

	names := filterNamesForHost(t, doc, "api.github.com")
	platform, policy := indexOf(names, "envoy.filters.http.ext_authz"), indexOf(names, mcpPolicyFilterName)
	require.GreaterOrEqual(t, policy, 0, "no policy filter in %v", names)
	assert.Less(t, platform, policy, "platform ext_authz must run first")
	for i, n := range names {
		if len(n) > len("credential_injector") && n[:len("credential_injector")] == "credential_injector" {
			assert.Less(t, policy, i, "policy check must run before credential injection")
		}
	}

	var cfg map[string]any
	for _, f := range httpFiltersForHost(t, doc, "api.github.com") {
		if f["name"] == mcpPolicyFilterName {
			cfg = f["typed_config"].(map[string]any)
		}
	}
	assert.Equal(t, false, cfg["failure_mode_allow"])
	assert.Equal(t, map[string]any{
		"max_request_bytes":     float64(4 << 20),
		"allow_partial_message": false,
		"pack_as_bytes":         true,
	}, cfg["with_request_body"])
	assert.Contains(t, clusterNames(doc), "mcp_policy_cluster")

	assert.Equal(t, "/check/inst-1/aiac,dg", cfg["http_service"].(map[string]any)["path_prefix"],
		"the controller names the agent and the applying checks; the agent's path only follows them")
}

// TEST_SCENARIO: model-provider chains are left to web search control: the policy enforcement point never reads a model call's body.
func TestMcpPolicyEnforcement_ModelChainsAreLeftAlone(t *testing.T) {
	doc := renderMcpPolicy(t, mcpPolicyCfg("policy.sentry-dam.svc.cluster.local"), gatewayChoices{McpPolicyEnforcement: true}, providerSecret(t))

	assert.NotContains(t, filterNamesForHost(t, doc, "llm.example.com"), mcpPolicyFilterName)
	assert.NotContains(t, clusterNames(doc), "mcp_policy_cluster")
}

// TEST_SCENARIO: with the check off, or on an install that names no policy service, the gateway renders no policy filter and no cluster.
func TestMcpPolicyEnforcement_OffOrUnconfiguredRendersNothing(t *testing.T) {
	off := renderMcpPolicy(t, mcpPolicyCfg("policy.sentry-dam.svc.cluster.local"), gatewayChoices{}, githubSecret())
	assert.NotContains(t, filterNamesForHost(t, off, "api.github.com"), mcpPolicyFilterName)
	assert.NotContains(t, clusterNames(off), "mcp_policy_cluster")

	unconfigured := renderMcpPolicy(t, mcpPolicyCfg(""), gatewayChoices{McpPolicyEnforcement: true}, githubSecret())
	assert.NotContains(t, filterNamesForHost(t, unconfigured, "api.github.com"), mcpPolicyFilterName)
	assert.NotContains(t, clusterNames(unconfigured), "mcp_policy_cluster")
}

// TEST_SCENARIO: the choice is part of the gateway's revision, so turning it on or off rolls that agent's gateway, while an agent that leaves it off keeps its revision.
func TestMcpPolicyEnforcement_TogglingRollsTheGateway(t *testing.T) {
	cfg := mcpPolicyCfg("policy.sentry-dam.svc.cluster.local")
	secrets := []corev1.Secret{githubSecret()}
	off := envoyGatewayRev(cfg, secrets, nil, gatewayChoices{})
	on := envoyGatewayRev(cfg, secrets, nil, gatewayChoices{McpPolicyEnforcement: true})

	assert.Equal(t, envoySecretsRev(secrets, nil), off)
	assert.NotEqual(t, off, on)
	assert.NotEqual(t, on, envoyGatewayRev(cfg, secrets, nil, gatewayChoices{WebSearchControl: true}))
}

// TEST_SCENARIO: the Agent spec is the one source of the choice.
func TestMcpPolicyEnforcement_ComesFromTheAgentSpec(t *testing.T) {
	assert.Equal(t, gatewayChoices{McpPolicyEnforcement: true}, gatewayChoicesOf(&apiv1.AgentSpec{McpPolicyEnforcement: true}))
	assert.Equal(t, "aiac,dg", gatewayChoicesOf(&apiv1.AgentSpec{McpPolicyDisabledChecks: []string{"dg", "aiac", "dg"}}).McpPolicyDisabled)
}

func policyPathPrefix(t *testing.T, doc map[string]any) string {
	t.Helper()
	for _, f := range httpFiltersForHost(t, doc, "api.github.com") {
		if f["name"] == mcpPolicyFilterName {
			return f["typed_config"].(map[string]any)["http_service"].(map[string]any)["path_prefix"].(string)
		}
	}
	require.FailNow(t, "no policy filter")
	return ""
}

// TEST_SCENARIO: a check the owner turned off is left out of the path the policy service reads; with every check off the path says none, so the service applies nothing rather than everything.
func TestMcpPolicyEnforcement_DisabledChecksLeaveThePath(t *testing.T) {
	cfg := mcpPolicyCfg("policy.sentry-dam.svc.cluster.local")
	dgOff := gatewayChoicesOf(&apiv1.AgentSpec{McpPolicyEnforcement: true, McpPolicyDisabledChecks: []string{"dg"}})
	assert.Equal(t, "/check/inst-1/aiac", policyPathPrefix(t, renderMcpPolicy(t, cfg, dgOff, githubSecret())))

	allOff := gatewayChoicesOf(&apiv1.AgentSpec{McpPolicyEnforcement: true, McpPolicyDisabledChecks: []string{"dg", "aiac"}})
	assert.Equal(t, "/check/inst-1/none", policyPathPrefix(t, renderMcpPolicy(t, cfg, allOff, githubSecret())))
}

// TEST_SCENARIO: turning a check off or on is part of the gateway's revision, so it rolls that agent's gateway; the order the owner turned them off in does not matter.
func TestMcpPolicyEnforcement_ChecksRollTheGateway(t *testing.T) {
	cfg := mcpPolicyCfg("policy.sentry-dam.svc.cluster.local")
	secrets := []corev1.Secret{githubSecret()}
	on := envoyGatewayRev(cfg, secrets, nil, gatewayChoicesOf(&apiv1.AgentSpec{McpPolicyEnforcement: true}))
	dgOff := envoyGatewayRev(cfg, secrets, nil, gatewayChoicesOf(&apiv1.AgentSpec{McpPolicyEnforcement: true, McpPolicyDisabledChecks: []string{"dg"}}))
	assert.NotEqual(t, on, dgOff)
	ab := gatewayChoicesOf(&apiv1.AgentSpec{McpPolicyEnforcement: true, McpPolicyDisabledChecks: []string{"aiac", "dg"}})
	ba := gatewayChoicesOf(&apiv1.AgentSpec{McpPolicyEnforcement: true, McpPolicyDisabledChecks: []string{"dg", "aiac"}})
	assert.Equal(t, ab, ba)
}
